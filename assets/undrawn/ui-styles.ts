export const CSS = `
/* Engine dev status (git hash / FPS) is diagnostics, not artwork. It stays
   reachable through the forgeax dev status command. The host stylesheet sets
   its own display rule, so hiding it here needs !important: a plain display
   rule let the bar show through and overlap the bottom-left control hints. */
#forgeax-status { display: none !important; }
.undrawn-ui .boot-loading { position: fixed; inset: 0; z-index: 100; display: grid; place-items: center; background: radial-gradient(circle at 50% 42%, #FFFDF8 0, #F7F4EE 58%, #E9E2D6 100%); }
.undrawn-ui .boot-loading[hidden] { display: none; }
.undrawn-ui .boot-loading-card { width: min(280px, 72vw); text-align: center; }
.undrawn-ui .boot-loading-brand { font-family: var(--u-serif); font-size: calc(22px * var(--u-font-scale, 1)); letter-spacing: .16em; color: var(--u-ink); }
.undrawn-ui .boot-loading-brand span { margin-left: 8px; font-size: calc(12px * var(--u-font-scale, 1)); letter-spacing: .2em; color: var(--u-brown); }
.undrawn-ui .boot-loading-line { height: 2px; margin: 18px 0 10px; overflow: hidden; background: #3443541f; }
.undrawn-ui .boot-loading-line i { display: block; width: 42%; height: 100%; background: var(--u-gold); animation: undrawn-loading 1.25s ease-in-out infinite; }
.undrawn-ui .boot-loading-text { font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: .08em; color: var(--u-muted); }
@keyframes undrawn-loading { 0% { transform: translateX(-110%); } 100% { transform: translateX(345%); } }
/* The engine canvas spans the whole window while the rail overlays its right
   side. Shift the rendered image so the world centre lands in the visible 3D
   area instead of behind the rail. Scope to OUR canvas: host dev UI may add
   other canvases that must not be translated. */
#app-shell > canvas { transform-origin: 0 0; transform: translate(calc(-1 * var(--undrawn-canvas-shift, 0px)), calc(-1 * var(--undrawn-canvas-shift-y, 0px))) scale(var(--undrawn-canvas-scale, 1)); }
/* The canvas is laid out at window x devicePixelRatio and scaled back here, so
   the host's one-pixel-per-CSS-pixel buffer lands on the real physical pixels.
   transform-origin 0 0 keeps the existing shift arithmetic unchanged. */
/* Honour the OS reduced-motion setting for the two infinite CSS animations. */
@media (prefers-reduced-motion: reduce) {
  .undrawn-ui *, .undrawn-ui *::before, .undrawn-ui *::after {
    animation-duration: .001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .001ms !important;
  }
}
/* One palette, defined once. A future dark theme only needs to override the
   --u-* variables; the alpha-suffixed decorative colours are still authored
   per-rule and would need their own contrast pass before such a theme ships. */
.undrawn-ui[data-large-text="true"] { --u-font-scale: 1.15; }
.undrawn-ui {
  --u-font-scale: 1;
  --u-ink: #344354; --u-paper: #F7F4EE; --u-gold: #D8B17B;
  --u-amber: #BA7517; --u-brown: #7A5B22; --u-coral: #D87983;
  --u-deep: #16293B; --u-white: #FFFFFF; --u-ivory: #F6F1E5;
  /* Ink ramp, MEASURED against the paper (#F7F4EE): ink 9.2, muted 5.2,
     soft 4.2, faint 3.6, ghost 2.6. Faint is the floor for anything a player
     has to read; ghost is ornament only (English kickers, seals). The old
     values put faint at 2.3, which is why axis numbers, captions and list
     numerals were legible only on a good monitor. */
  --u-muted: #5a6874; --u-soft: #6C7783; --u-faint: #76828E; --u-ghost: #8E99A4;
  /* Text needs a darker amber than the fills do: --u-amber stays warm for
     buttons and markers, --u-amber-ink (4.6) carries small amber type. */
  --u-amber-ink: #9C620D;
  /* Tracking: three tiers for type, so labels stop drifting between 15 ad-hoc
     values. Display tracking (brand, kickers) stays hand-tuned per surface. */
  --u-track-meta: .04em; --u-track-label: .1em; --u-track-head: .16em;
  /* Leading: three tiers. Dense is what the measured density plates use,
     body is the default, airy is for lists and prose. */
  --u-lead-dense: 1.3; --u-lead-body: 1.5; --u-lead-airy: 1.7;
  /* One 4px spacing scale for the floating cards and horizontal rhythm.
     Vertical dock/section heights are measured at runtime by the density
     tiers, so they are deliberately left on their proven pixel values. */
  --u-sp-1: 4px; --u-sp-2: 8px; --u-sp-3: 12px; --u-sp-4: 16px; --u-sp-5: 24px;
  --cell: 28px; position: absolute; inset: 0; display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(320px, 1fr); pointer-events: none; font-family: -apple-system, "PingFang SC", sans-serif; color: var(--u-ink); }
/* Dark-theme HOOK ONLY, deliberately NOT wired to a UI switch. Overriding the
   --u-* variables is the extension point, but the ~30 translucent 8-digit
   decorative colours in this sheet are hand-tuned for the light palette. A
   trial toggle produced unreadable grey-on-grey buttons, so it was removed
   rather than shipped as a broken "feature". */
.undrawn-ui #world-area { position: relative; min-width: 0; pointer-events: auto; cursor: grab; touch-action: none; }
.undrawn-ui #world-area:active { cursor: grabbing; }
/* 52% lets the default readout stay on ONE line at 1024 wide (42% wrapped it
   after "刻度", leaving a two-character last line); the toast lane is measured
   against the real toast width, which is far narrower than this cap. */
.undrawn-ui .world-info { position: absolute; left: 24px; bottom: 20px; max-width: min(340px, 52%); }
/* The readout sits on the dusk sky, not on paper: the ivory scale rule above
   it was already drawn for a dark ground, while the text kept its paper-era
   slate (#2A3B4Dcc on #131a2e measured ~1.4:1). Ivory text plus a soft dark
   halo stays readable both on the sky and when the ground plane slides under
   the line at a low camera pitch. */
.undrawn-ui .world-readout { font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); letter-spacing: 0; color: #F6F1E5f2; min-height: 16px; text-wrap: pretty; text-shadow: 0 1px 2px #070B14c4, 0 0 6px #070B1466; }
.undrawn-ui .world-readout.active { color: #FFFDF6; font-weight: 600; }
/* The pick note answers "which cells made this block?" in the 3D area itself,
   so the eye never has to leave the block it is looking at. */
.undrawn-ui .pick-note { position: absolute; left: 24px; bottom: 20px; max-width: min(360px, 56%); text-wrap: balance; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: #FFFDF6; text-shadow: 0 1px 2px #070B14c4, 0 0 6px #070B1466; pointer-events: none; }
/* Use the same space for the selected block and the idle grid legend. */
.undrawn-ui .pick-note[hidden],
.undrawn-ui .pick-note:not([hidden]) ~ .world-info { display: none; }
/* A phone has no legend line under the world, so the note takes that strip
   instead of sitting on top of the blocks it is talking about. */
@media (max-width: 560px) { .undrawn-ui .pick-note { left: 16px; right: 16px; bottom: 12px; max-width: none; } }
.undrawn-ui .guide { position: absolute; left: 24px; top: 24px; width: 244px; box-sizing: border-box; background: #F7F4EEe6; border: 1px solid #34435422; border-left: 3px solid var(--u-gold); border-radius: 4px; padding: var(--u-sp-3) var(--u-sp-4); backdrop-filter: blur(6px); }
/* Reconstruction / walking feedback lives in the top-right of the 3D area,
   clear of the tutorial, feedback and ending cards, and never in the dock. */
.undrawn-ui .anim-status { position: absolute; right: 24px; top: 24px; display: flex; align-items: center; gap: var(--u-sp-2); padding: var(--u-sp-2) var(--u-sp-3); background: #F7F4EEe6; border: 1px solid #D8B17B66; border-radius: 3px; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); color: var(--u-brown); backdrop-filter: blur(6px); }
.undrawn-ui .anim-status[hidden] { display: none; }
/* Live camera compass, drawn as a pocket astrolabe plate in the same warm
   paper-and-ink language as the ATLAS sidebar. Sits under the transient anim
   badge so the two never overlap; axis colours match the drawing that FIXES
   each world axis (X=侧视紫, Y=俯视金, Z=主视蓝), teaching view<->axis at a glance. */
.undrawn-ui .compass { position: absolute; right: 24px; top: 62px; width: 122px; box-sizing: border-box; padding: 9px 10px 7px; background: #F7F4EEe8; border: 1px solid #34435444; border-radius: 3px; box-shadow: inset 0 0 0 3px #F7F4EE, inset 0 0 0 4px #3443541f; backdrop-filter: blur(6px); pointer-events: none; color: var(--u-ink); }
.undrawn-ui .compass-head { display: flex; justify-content: space-between; align-items: baseline; padding: 0 1px 5px; margin-bottom: 3px; border-bottom: 1px solid #3443541f; }
.undrawn-ui .compass-heading { font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-head); color: var(--u-soft); }
.undrawn-ui .compass-head-en { font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: .12em; color: var(--u-faint); }
.undrawn-ui .compass-svg { display: block; width: 100%; height: auto; margin: 0; }
.undrawn-ui .compass-face { fill: #FFFFFFcc; stroke: #34435426; stroke-width: .5; }
.undrawn-ui .compass-hatch { opacity: .5; }
.undrawn-ui .compass-ring { fill: none; stroke: #3443544d; stroke-width: 1; }
.undrawn-ui .compass-tick { stroke: #3443546b; stroke-width: .9; }
.undrawn-ui .compass-dial { fill: #FBFAF6a8; stroke: #34435433; stroke-width: .8; }
.undrawn-ui .compass-dial-inner { fill: none; stroke: #34435424; stroke-width: .6; stroke-dasharray: 1.5 2.2; }
.undrawn-ui .compass-rose path { fill: #D8B17B6b; }
.undrawn-ui .compass-rose .compass-rose-inner { fill: #34435414; }
.undrawn-ui .compass-axis { stroke-width: 2.2; stroke-linecap: round; }
.undrawn-ui .compass-label { font-size: calc(13px * var(--u-font-scale, 1)); font-weight: 700; text-anchor: middle; dominant-baseline: middle; }
.undrawn-ui #compass-axis-x { stroke: #786E97; } .undrawn-ui #compass-label-x { fill: #786E97; }
.undrawn-ui #compass-axis-y { stroke: #9C6A26; } .undrawn-ui #compass-label-y { fill: #9C6A26; }
.undrawn-ui #compass-axis-z { stroke: #63809B; } .undrawn-ui #compass-label-z { fill: #63809B; }
.undrawn-ui .compass-hub { fill: #344354; }
.undrawn-ui .compass-hub-core { fill: #D8B17B; }
.undrawn-ui .compass-foot { display: flex; align-items: center; gap: 5px; font-size: calc(11px * var(--u-font-scale, 1)); line-height: 1.3; color: var(--u-soft); white-space: nowrap; margin-top: 4px; padding: 5px 1px 0; border-top: 1px solid #3443541f; }
.undrawn-ui .compass-dot { flex: 0 0 6px; width: 6px; height: 6px; border-radius: 50%; background: #9C6A26; box-shadow: 0 0 0 2px #9C6A2626; }
.undrawn-ui .compass[data-view="S"] .compass-dot { background: #786E97; box-shadow: 0 0 0 2px #786E9726; }
.undrawn-ui .compass[data-view="F"] .compass-dot { background: #63809B; box-shadow: 0 0 0 2px #63809B26; }
.undrawn-ui .compass[data-tone="purple"] #compass-view { color: #786E97; font-weight: 600; }
.undrawn-ui .compass[data-tone="gold"] #compass-view { color: #9C6A26; font-weight: 600; }
.undrawn-ui .compass[data-tone="blue"] #compass-view { color: #63809B; font-weight: 600; }
.undrawn-ui .anim-pulse { width: 7px; height: 7px; flex: 0 0 7px; border-radius: 50%; background: var(--u-amber); animation: undrawn-pulse 1s ease-in-out infinite; }
@keyframes undrawn-pulse { 0%, 100% { opacity: .35; transform: scale(.8); } 50% { opacity: 1; transform: scale(1.15); } }
.undrawn-ui #progress.walking .resident-dot { animation: undrawn-walk .9s ease-in-out infinite; }
@keyframes undrawn-walk { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
.undrawn-ui .guide[hidden] { display: none; }
.undrawn-ui:has(#coach:not([hidden])) #guide { display: none; }
.undrawn-ui .guide-title { font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-head); color: var(--u-faint); margin-bottom: 8px; }
.undrawn-ui .guide ol { list-style: none; margin: 0; padding: 0; }
.undrawn-ui .guide li { display: flex; gap: 8px; align-items: baseline; font-size: calc(12px * var(--u-font-scale, 1)); line-height: var(--u-lead-airy); color: var(--u-soft); }
.undrawn-ui .guide li .n { flex: 0 0 12px; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-faint); font-variant-numeric: tabular-nums; }
.undrawn-ui .guide li.current { color: var(--u-ink); font-weight: 600; }
.undrawn-ui .guide li.current .n { color: var(--u-amber-ink); }
.undrawn-ui .guide li.done { color: var(--u-muted); }
.undrawn-ui .guide li.done .n { color: #639922; }
/* The opening guide's pointer: a ring on the control this step needs and one
   line beside it. Entirely pointer-events: none — it must never swallow the
   click it is asking for. */
.undrawn-ui .coach { position: absolute; inset: 0; z-index: 14; pointer-events: none; }
.undrawn-ui .coach[hidden] { display: none; }
.undrawn-ui .world-expand { display: none; }
.undrawn-ui .coach-ring { position: absolute; box-sizing: border-box; border: 2px solid var(--u-amber); border-radius: 6px; box-shadow: 0 0 0 4px #BA751724; animation: coach-pulse 1.8s ease-in-out infinite; }
.undrawn-ui .coach-tip { position: absolute; display: flex; align-items: baseline; gap: 6px; max-width: min(360px, 78vw); box-sizing: border-box; padding: 6px 10px; background: #16293Bf2; color: #FFFDF6; border-radius: 4px; font-size: calc(12px * var(--u-font-scale, 1)); line-height: 1.5; box-shadow: 0 8px 20px #070B1438; }
/* The pointer is drawn from the tip's own colour, so it needs no border and no
   extra element; --tip-arrow / --tip-arrow-y are measured in renderCoach()
   against the ring, on the edge that faces it. */
.undrawn-ui .coach-tip::before { content: ''; position: absolute; width: 10px; height: 10px; background: #16293Bf2; transform: rotate(45deg); border-radius: 1px; }
.undrawn-ui .coach-tip[data-side="below"]::before { top: -4px; left: var(--tip-arrow, 24px); }
.undrawn-ui .coach-tip[data-side="above"]::before { bottom: -4px; left: var(--tip-arrow, 24px); }
.undrawn-ui .coach-tip[data-side="right"]::before { left: -4px; top: var(--tip-arrow-y, 50%); }
.undrawn-ui .coach-tip[data-side="left"]::before { right: -4px; top: var(--tip-arrow-y, 50%); }
.undrawn-ui .coach-step { flex: 0 0 auto; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: .06em; color: #D8B17B; font-variant-numeric: tabular-nums; }
/* The one interactive part: the tip itself stays click-through so it can never
   swallow the click it asks for, and the dismissal is a real button. */
.undrawn-ui .coach-skip { flex: 0 0 auto; min-height: 32px; margin: -5px 0 -5px 2px; padding: 0 3px; background: none; border: 0; font: inherit; font-size: calc(11px * var(--u-font-scale, 1)); color: #D8B17B; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; pointer-events: auto; }
.undrawn-ui .coach-skip:hover { color: #FFFDF6; }
@keyframes coach-pulse { 0%, 100% { box-shadow: 0 0 0 3px #BA751724; } 50% { box-shadow: 0 0 0 8px #BA751712; } }
/* Dynamic feedback floats over the scene so the dock height stays constant. */
.undrawn-ui .feedback { position: absolute; left: 24px; bottom: 62px; width: 258px; box-sizing: border-box; padding: var(--u-sp-2) var(--u-sp-3); background: #F7F4EEe6; border-left: 2px solid #34435433; border-radius: 3px; backdrop-filter: blur(6px); font-size: calc(12px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); }
.undrawn-ui .feedback[hidden] { display: none; }
.undrawn-ui .feedback .conflict { margin-top: 0; }
.undrawn-ui .feedback[data-conflict="false"] .hint { margin-top: 0; text-wrap: balance; }
.undrawn-ui .feedback[data-conflict="true"] { width: 272px; }
/* A red conflict warning used to sit bottom-left, where on short viewports it
   covered the lower blocks by ~35px. Move only the warning to the clear
   top-left corner; ordinary preview hints keep their familiar bottom slot. */
.undrawn-ui .feedback[data-conflict="true"],
.undrawn-ui .feedback[data-stuck="true"] { top: 24px; bottom: auto; border-left-color: var(--u-coral); background: #F7F4EEf5; }
.undrawn-ui .feedback[data-stuck="true"] { border-left-color: var(--u-amber); width: 320px; }
.undrawn-ui #sidebar { position: relative; min-width: 0; height: 100%; overflow: hidden; pointer-events: auto; background: #F7F4EEF2; border-left: 1px solid #34435422; padding: 18px 18px 0; box-sizing: border-box; backdrop-filter: blur(8px); display: flex; flex-direction: column; }
.undrawn-ui .sidebar-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; margin-right: -8px; padding-right: 8px; display: flex; flex-direction: column; }
.undrawn-ui .dock { flex: 0 0 auto; border-top: 1px solid #34435422; padding: 8px 0 10px; background: var(--u-paper); }
.undrawn-ui .draft-tools { display: flex; align-items: center; gap: 6px; margin: 0 0 7px; padding: 5px 8px; border: 1px dashed #D8B17B88; border-radius: 4px; background: #D8B17B12; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-brown); }
.undrawn-ui .draft-tools[hidden] { display: none; }
.undrawn-ui .draft-tools span { margin-right: auto; font-variant-numeric: tabular-nums; }
.undrawn-ui .draft-tools button { flex: 0 0 auto; border: 1px solid #34435433; border-radius: 3px; background: #FFFFFFc9; color: var(--u-ink); padding: 4px 8px; font: inherit; cursor: pointer; }
.undrawn-ui .draft-tools button:disabled { opacity: .45; cursor: default; }
/* Masthead: the wordmark and its Chinese name share ONE baseline, so the rail
   spends a single line on identity. The tagline keeps its own line because the
   engraved rule under it is part of the page's header. */
.undrawn-ui .brand-en { display: inline; font-size: 22px; font-weight: 700; letter-spacing: .28em; }
.undrawn-ui .brand-cn { display: inline; margin-left: 10px; font-size: calc(13px * var(--u-font-scale, 1)); letter-spacing: .4em; color: var(--u-soft); }
.undrawn-ui .brand-tag { font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-faint); margin-top: 6px; letter-spacing: var(--u-track-meta); }
@media (max-width: 560px) {
  /* The rail's hard 320px floor left the 3D strip only ~160px at 480px wide.
     Rebalance to near half/half so the voxel subject stays visible; the cell
     size and layout tier are re-measured from the new real width. */
  .undrawn-ui { grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); }
  .undrawn-ui #sidebar { padding: 12px 12px 0; }





  /* Leave the narrow mobile strip free for feedback and block coordinates. */
  .undrawn-ui .guide, .undrawn-ui .world-info { display: none; }
  /* The compass stays (it is the only view-orientation cue) but shrinks and
     tucks under the animation status so the narrow strip keeps its blocks. */
  .undrawn-ui .compass { right: 12px; top: 56px; width: 96px; padding: 6px 7px 5px; }
  .undrawn-ui .compass-head { padding-bottom: 3px; margin-bottom: 2px; }
  .undrawn-ui .compass-tick:not(.major), .undrawn-ui .compass-rose-inner, .undrawn-ui .compass-dial-inner { display: none; }
  .undrawn-ui .compass-foot { font-size: calc(11px * var(--u-font-scale, 1)); gap: 3px; margin-top: 2px; padding-top: 3px; }
}


.undrawn-ui #daily-open { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 5px; border: 1px solid #D8B17B88; background: #D8B17B1f; color: var(--u-amber-ink); border-radius: 3px; padding: 3px 7px; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); cursor: pointer; white-space: nowrap; }
.undrawn-ui #daily-open::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--u-amber); }
.undrawn-ui #daily-open[data-done="true"] { border-color: #34435433; background: #FFFFFFb8; color: var(--u-muted); }
.undrawn-ui #daily-open[data-done="true"]::before { background: #34435455; }
.undrawn-ui #daily-open:hover { border-color: var(--u-amber); background: #D8B17B33; }
/* The rule sheet is always reachable, even when the rail has no room. */
.undrawn-ui #rule-toggle { flex: 0 0 auto; border: 1px solid #34435444; background: #FFFFFFb8; color: var(--u-muted); border-radius: 3px; padding: 3px 7px; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); cursor: pointer; white-space: nowrap; }
.undrawn-ui #menu-open { flex: 0 0 auto; border: 1px solid #34435444; background: #FFFFFFb8; color: var(--u-muted); border-radius: 3px; padding: 3px 7px; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); cursor: pointer; white-space: nowrap; }
.undrawn-ui #menu-open:hover { border-color: var(--u-amber); color: var(--u-brown); background: #D8B17B1f; }
.undrawn-ui #rule-toggle:hover, .undrawn-ui #rule-toggle.active { border-color: var(--u-amber); color: var(--u-brown); background: #D8B17B1f; }
.undrawn-ui #rule-toggle[data-level="03"], .undrawn-ui #rule-toggle[data-level="04"] { border-color: #BA751788; color: var(--u-brown); }
/* Three layouts chosen at runtime so F/T/S fit on one screen. */
.undrawn-ui #views { position: relative; display: grid; flex: 0 0 auto; gap: 10px; align-content: start; justify-content: start; overflow-x: auto; padding-bottom: 2px; margin-bottom: 10px; }
/* The rule plate used to start 1px under the lowest drawing row, so the card
   read as glued to the 俯视图 grid. The plate is flex:1 1 0 and the density
   fitter measures its real box, so this gap costs plate height, never rules. */
/* The three sheets are narrower than the rail on wide viewports. Centre them
   over the rail so the drawings sit under the title and the rule plate instead
   of hugging the left edge with a 230px void on the right. The safe keyword
   keeps the old left alignment whenever the sheets really are wider than the
   rail, so an overflow can still be scrolled to from its start. */
@supports (justify-content: safe center) {
  .undrawn-ui #views { justify-content: safe center; }
}
/* One row of three: the captions share a top edge, so the eye reads
   主视图 / 俯视图 / 侧视图 as one header line and the sheets hang below it at
   their own heights. Centring each sheet against the tallest one staggered the
   captions, which read as a mistake rather than as balance. */
.undrawn-ui #views.layout-a { grid-template-columns: repeat(3, max-content); align-items: start; }
.undrawn-ui #views.layout-b { grid-template-columns: repeat(2, max-content); }
/* F over S beside T: the columns are independent, so nothing stretches and no
   blank rectangle appears. T spans both rows so the two short sheets and the
   tall one share one top edge. */
.undrawn-ui #views.layout-d { grid-template-columns: repeat(2, max-content); align-items: start; }
.undrawn-ui #views.layout-c { grid-template-columns: max-content; }
.undrawn-ui .view-panel { min-width: 0; }
.undrawn-ui .view-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; margin-bottom: 5px; max-width: var(--panel-w, none); }
.undrawn-ui .view-name { font-size: calc(12px * var(--u-font-scale, 1)); font-weight: 600; color: var(--accent-ink, var(--u-ink)); white-space: nowrap; flex: 0 0 auto; }
.undrawn-ui .view-sub { display: flex; min-width: 0; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-soft); white-space: nowrap; overflow: hidden; }
.undrawn-ui .view-axis { flex: 0 0 auto; }
/* The separator is a real margin, not a leading space in the text: a space at
   the start of an inline box collapses, which glued the dot to the axis. */
.undrawn-ui .view-tone { flex: 0 1 auto; min-width: 0; margin-left: 5px; overflow: hidden; text-overflow: ellipsis; }
.undrawn-ui .view-tone::before { content: '·'; margin-right: 3px; }
/* Measured in renderViews(): a panel that cannot hold the colour name keeps
   the axis and drops the tone instead of ellipsizing the maths away. The
   tighter gap then gives the axis back the pixels the name was spending. */
.undrawn-ui .view-panel[data-tight="true"] .view-tone { display: none; }
.undrawn-ui .view-panel[data-tight="true"] .view-head { gap: var(--u-sp-1); }
/* width: max-content keeps the tray the size of its cells. A panel that spans
   two columns (layout b's T) would otherwise stretch the tray into the blank
   space beside it, and a grey rectangle with no pixels in it reads as a bug. */
.undrawn-ui .pixel-grid { display: grid; gap: 3px; background: #3443540d; padding: 4px; border-radius: 3px; width: max-content; }
.undrawn-ui .axis-label { font-size: calc(11px * var(--u-font-scale, 1)); line-height: 1; color: var(--u-soft); text-align: center; align-self: center; justify-self: center; font-variant-numeric: tabular-nums; }
/* A stroke is a physical act: the cell answers the press and the fill eases in
   instead of snapping, so a sheet does not flicker when one commit changes
   several cells at once. Transform never touches the grid's geometry. */
.undrawn-ui .pixel { position: relative; width: var(--cell); height: var(--cell); min-width: 12px; padding: 0; box-sizing: border-box; border: 1px solid #34435422; border-radius: 2px; background: var(--u-white); transition: background-color .12s ease, border-color .12s ease, box-shadow .12s ease, transform .08s ease; }
.undrawn-ui .pixel.editable:active { transform: scale(.92); }
/* The inset ring is a SHAPE cue, not just a colour: an enabled pixel stays
   distinguishable for players who cannot read the accent hue. */
.undrawn-ui .pixel.on { background: var(--accent); border-color: var(--accent); box-shadow: inset 0 0 0 2px #34435455; }
.undrawn-ui .pixel.fixed-on:not(.on) { background: var(--accent); border-color: var(--accent); opacity: .85; }
/* On a 7x7 sheet only 2-3 cells are editable, drowned in ~140 locked cells.
   Give the editable ones a warm-gold dashed outline, an ivory tint and a
   corner dot (shape, not just colour), while quieting the locked hatch/x so
   the player can see at a glance where a stroke is possible. */
.undrawn-ui .pixel.editable { cursor: pointer; border: 1.5px dashed #BA7517b0; background: #FFFDF6; }
.undrawn-ui .pixel.editable::after { content: ''; position: absolute; top: 2px; left: 2px; width: 4px; height: 4px; border-radius: 50%; background: var(--u-amber); }
.undrawn-ui .pixel.on.editable { background: var(--accent); border-color: var(--accent); }
.undrawn-ui .pixel.editable:hover { outline: 2px solid var(--accent); outline-offset: 1px; }
/* Locked cells are distinguished by shape/texture, never colour alone. */
.undrawn-ui .pixel.locked { background: repeating-linear-gradient(135deg, #34435408 0 3px, #34435411 3px 6px); border-style: solid; }
.undrawn-ui .pixel.locked::after { content: '×'; position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: calc(11px * var(--u-font-scale, 1)); line-height: 1; color: #34435440; }
.undrawn-ui .pixel.fixed-on::after { content: ''; position: absolute; top: 2px; right: 2px; width: 4px; height: 4px; border-radius: 50%; background: var(--u-ink); }
.undrawn-ui .pixel.ineffective::before { content: ''; position: absolute; bottom: 2px; right: 2px; width: 4px; height: 4px; border-radius: 50%; background: var(--u-gold); box-shadow: 0 0 3px var(--u-gold); }
/* A hinted cell: an amber ring means "light this", a coral ring means "close
   this". The ring is drawn OUTSIDE the cell so it stays visible on a lit
   pixel, and the pulse is the only animated thing on the sheet, so a hint can
   never be mistaken for a state the player already achieved. */
.undrawn-ui .pixel[data-hint] { outline: 2px solid var(--u-amber); outline-offset: 2px; animation: undrawn-hint 1.4s ease-in-out infinite; }
.undrawn-ui .pixel[data-hint="off"] { outline-color: var(--u-coral); }
/* A picked block's three author cells. A box-shadow, not an outline, so a pick
   and a hint ring on the same cell stay visible together. */
/* Colour-vision assistance: the hint and pick rings were the last places where
   a hue carried meaning on its own (amber = on, coral = off, teal = picked), so
   the mode gives each one a colour that survives simulation AND keeps the
   sentence that names the cells, which is the cue that never depended on hue. */
.undrawn-ui[data-cvd="true"] .pixel[data-hint] { outline-color: #0072B2; }
.undrawn-ui[data-cvd="true"] .pixel[data-hint="off"] { outline-color: #D55E00; }
.undrawn-ui[data-cvd="true"] .view-panel[data-hint="true"] { border-color: #0072B2; box-shadow: inset 0 0 0 1px #0072B2, inset 0 0 0 4px #0072B226; }
.undrawn-ui[data-cvd="true"] .pixel[data-pick] { box-shadow: 0 0 0 2px #009E73, 0 0 0 5px #009E7333; }
.undrawn-ui[data-cvd="true"] .pixel[data-pick="pinned"] { box-shadow: 0 0 0 3px #009E73, 0 0 0 7px #009E7340; }
.undrawn-ui .pixel[data-pick] { box-shadow: 0 0 0 2px #1F8A8F, 0 0 0 5px #1F8A8F33; }
.undrawn-ui .pixel[data-pick="pinned"] { box-shadow: 0 0 0 3px #1F8A8F, 0 0 0 7px #1F8A8F40; }
/* Tier 2 rings the cells WITHOUT a direction: the same amber, but dashed, so
   "a cell here must change" never reads as "light it". */
.undrawn-ui .pixel[data-hint="cell"] { outline-style: dashed; }
/* Tier 1 points at a whole drawing. The frame uses the HINT colour on every
   sheet, not the sheet's own accent: the F sheet's mist blue disappeared into
   the paper, and a hint that cannot be seen is not a hint. */
.undrawn-ui .view-panel[data-hint="true"] { border-color: var(--u-amber); box-shadow: inset 0 0 0 1px var(--u-amber), inset 0 0 0 4px #D8B17B26; }
@keyframes undrawn-hint { 0%, 100% { outline-offset: 2px; } 50% { outline-offset: 4px; } }
@media (prefers-reduced-motion: reduce) { .undrawn-ui .pixel[data-hint] { animation: none; } }
.undrawn-ui .pixel.editable:disabled { cursor: default; }
.undrawn-ui .pixel.editable[data-conflict] { border: 2px solid #A52C42; }
.undrawn-ui .pixel.editable[data-conflict]::after {
  content: '!'; top: 50%; left: 50%; transform: translate(-50%, -50%);
  display: grid; place-items: center; width: min(15px, 100%); height: min(15px, 100%);
  font: 700 11px/1 system-ui; color: white; background: #98273F;
}
.undrawn-ui .status { font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-muted); }
.undrawn-ui .status-row { display: flex; justify-content: space-between; align-items: baseline; padding: 2px 0; border-bottom: 1px solid #34435411; }
/* The last readout does not need a trailing rule hanging in the dock's
   bottom padding: one separator between the two rows is enough. */
.undrawn-ui .status-row:last-child { border-bottom: 0; }
/* The par target is always visible: "N / 最优 M" gives the player a reason to
   retry a level even after clearing it, with no leaderboard or save system. */
.undrawn-ui .par-readout { display: inline-flex; align-items: baseline; gap: 5px; }
.undrawn-ui .par-readout strong { font-size: calc(14px * var(--u-font-scale, 1)); font-weight: 600; color: var(--u-ink); }
.undrawn-ui .par-readout strong.over-par { color: var(--u-amber-ink); }
.undrawn-ui .par-readout .best { font-style: normal; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); color: var(--u-faint); }
.undrawn-ui .resident-progress { display: inline-flex; align-items: center; gap: 4px; }
/* The letter carries identity, the ring carries hue. Pastel-on-paper was 1.6
   for the letter, and white-on-pastel was worse once the dot filled in. */
.undrawn-ui .resident-dot { width: 15px; height: 15px; border-radius: 50%; border: 1.5px solid var(--dot); color: var(--u-ink); background: transparent; display: inline-flex; align-items: center; justify-content: center; font-size: calc(11px * var(--u-font-scale, 1)); font-weight: 700; line-height: 1; }
.undrawn-ui .resident-dot.arrived { background: var(--dot); color: var(--u-ink); box-shadow: 0 0 5px var(--dot); }
/* "This rewrite moves them": a ring around the resident's own colour, distinct
   from the solid fill of an arrived dot and from the walking pulse. It is the
   cheapest possible read of the reach preview. */
.undrawn-ui .resident-dot.will-walk { box-shadow: 0 0 0 2px var(--dot); background: color-mix(in srgb, var(--dot) 35%, transparent); }
.undrawn-ui .reach-note { font-style: normal; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-brown); margin-left: 4px; white-space: nowrap; }
.undrawn-ui .resident-progress strong.pending { opacity: .45; }
.undrawn-ui .conflict { color: #942C40; margin-top: 6px; }
/* #stuck keeps the raw joined sentence in the DOM (playthrough R07 reads its
   textContent; screen readers announce it) but players see the structured card.
   A visually-hidden node cannot use display:none — that would empty the
   accessibility tree — so clip it to a pixel instead. */
.undrawn-ui .stuck { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.undrawn-ui .stuck:empty { display: none; }
/* A permanently mounted live region for real diagnoses. The visible #feedback
   card toggles its hidden state AND writes its text while hidden, so a screen
   reader gets no subtree change to announce when it appears. This node never hides;
   it carries only conflict/stuck (never the high-frequency preview hint), so
   annunciators speak the diagnosis once instead of flooding on every click. */
.undrawn-ui .a11y-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.undrawn-ui .stuck-card { margin-top: 6px; border-top: 1px solid #34435426; padding-top: 6px; }
.undrawn-ui .stuck-card[hidden] { display: none; }
.undrawn-ui .stuck-row + .stuck-row { margin-top: 7px; padding-top: 6px; border-top: 1px dotted #34435433; }
.undrawn-ui .stuck-head { font-size: calc(12px * var(--u-font-scale, 1)); font-weight: 600; line-height: var(--u-lead-body); color: var(--u-brown); text-wrap: balance; }
.undrawn-ui .stuck-detail { margin-top: 1px; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: var(--u-soft); text-wrap: pretty; }
.undrawn-ui .conflict.active { font-weight: 600; padding: 5px 7px; background: #D879831a; border-left: 2px solid var(--u-coral); border-radius: 2px; text-wrap: balance; }
.undrawn-ui .hint { margin-top: 5px; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-soft); line-height: var(--u-lead-body); }
/* The engine status line is a ONE-SHOT toast, not a permanent HUD row. Its
   text stays in the DOM for screen readers and acceptance scripts; visibility
   is keyed to messageSeq so repeated echoes never re-trigger the fade. */
/* Bottom-CENTRE toasts used to sit on top of the bottom-left camera hints
   (32px overlap at 1200x760, 124px at 800x500). Give the toast its own
   bottom-right lane and keep the hint's width inside the left lane. */
.undrawn-ui .toast { position: absolute; left: auto; right: var(--u-sp-5); bottom: 22px; transform: translateY(8px); max-width: min(300px, 40%); box-sizing: border-box; padding: var(--u-sp-2) var(--u-sp-4); background: #344354e8; color: var(--u-paper); border-radius: 3px; font-size: calc(12px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); letter-spacing: var(--u-track-meta); text-align: center; opacity: 0; visibility: hidden; transition: opacity .22s ease, transform .22s ease, visibility .22s; pointer-events: none; z-index: 12; }
.undrawn-ui .toast:empty { display: none; }
.undrawn-ui .toast.show { opacity: 1; visibility: visible; transform: translateY(0); }
/* The closing summary uses the space left after laying out the final drawings. */
.undrawn-ui .rail-note { flex: 1 1 0%; min-height: 0; overflow: hidden; display: flex; flex-direction: column; justify-content: flex-start; background: transparent; border-top: 1px solid transparent; border-radius: 3px; }
.undrawn-ui .rail-note:not([data-mode="rule"]) { justify-content: center; }
/* While the opening pointer is up, the sheet keeps a lane of plain paper under
   it for the callout to land in (see renderCoach). The lane is the sheet's own
   margin, so the plate's box — and every measurement of it — stays honest. */
.undrawn-ui[data-coach="open"] #views { margin-bottom: 44px; }
.undrawn-ui .swatch { display: inline-block; width: 12px; height: 12px; box-sizing: border-box; border: 1px solid #34435433; border-radius: 2px; }
.undrawn-ui .sw-fixed { background: var(--u-ivory); }
.undrawn-ui .sw-dynamic { background: #68AEB4; border-color: #4C8F95; }
.undrawn-ui .sw-locked { background: repeating-linear-gradient(135deg, #3443540a 0 3px, #34435433 3px 6px); }
.undrawn-ui .sw-resident { background: var(--u-gold); border-color: var(--u-amber); border-radius: 50%; }
.undrawn-ui .phase-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-muted); }
.undrawn-ui .phase-row code { font-family: ui-monospace, Menlo, monospace; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-brown); }
.undrawn-ui .phase-row b { font-weight: 500; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-faint); white-space: nowrap; }
.undrawn-ui .phase-note { margin-top: 7px; padding-top: 5px; border-top: 1px solid #34435414; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-dense); color: var(--u-soft); text-wrap: balance; }
/* Full rule sheet: reachable from the level header at EVERY level/viewport. */
/* A POPOVER, not a full-height panel: height comes from its content, and
   alignCanvas() caps it with a measured max-height so it scrolls only when
   the sidebar is genuinely too short. The old fixed bottom offset stretched
   the sheet to the dock on every viewport and left a large blank lower half. */
.undrawn-ui .rule-detail { position: absolute; left: 10px; right: 10px; top: 10px; bottom: auto; z-index: 20; box-sizing: border-box; overflow-y: auto; padding: var(--u-sp-3) var(--u-sp-4); background: var(--u-paper); border: 1px solid #34435433; border-left: 3px solid var(--u-gold); border-radius: 4px; box-shadow: 0 12px 32px #34435424; }
.undrawn-ui .rule-detail[hidden] { display: none; }
/* Only one source of rules on screen at a time: hide the plate and the two
   floating helper cards while the full sheet is open. visibility keeps their
   measured boxes so reopening cannot shift the density tiers. */
.undrawn-ui[data-detail="open"] .rail-note,
.undrawn-ui[data-detail="open"] .rule-inboard,
.undrawn-ui[data-detail="open"] .phase-hint { visibility: hidden; }
.undrawn-ui .rule-detail-head { position: sticky; top: calc(-1 * var(--u-sp-3)); z-index: 1; background: var(--u-paper); padding-block: 5px; border-bottom: 1px solid #3443541f; display: flex; justify-content: space-between; align-items: baseline; gap: 8px; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-head); color: var(--u-faint); }
.undrawn-ui .rule-detail-head em { font-style: normal; letter-spacing: var(--u-track-meta); color: var(--u-brown); }
.undrawn-ui .rule-detail-head button { flex: 0 0 auto; min-height: 32px; border: 1px solid #34435433; background: #FFFFFFb8; color: var(--u-muted); border-radius: 3px; padding: 3px 8px; font-size: calc(11px * var(--u-font-scale, 1)); cursor: pointer; }
.undrawn-ui .detail-formula { margin-top: var(--u-sp-3); font-family: ui-monospace, "SFMono-Regular", Menlo, monospace; font-size: calc(13px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: var(--u-ink); white-space: nowrap; }
.undrawn-ui .detail-note { margin-top: var(--u-sp-2); font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: var(--u-soft); text-wrap: pretty; }
/* Section separators share ONE rhythm: 16px above, 12px of padding under the
   rule, 8px before the content. Previously 16/10/8 and 14/10 mixed two
   different scales inside the same sheet. */
.undrawn-ui .detail-section { margin: var(--u-sp-4) 0 var(--u-sp-2); padding-top: var(--u-sp-3); border-top: 1px solid #34435414; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-head); color: var(--u-faint); }
.undrawn-ui .detail-legend { display: grid; grid-template-columns: 1fr 1fr; gap: var(--u-sp-2) 10px; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-muted); }
.undrawn-ui .detail-legend span { display: inline-flex; align-items: center; gap: 6px; }
.undrawn-ui .detail-goal { font-size: calc(12px * var(--u-font-scale, 1)); font-weight: 600; color: var(--u-ink); text-wrap: balance; }
.undrawn-ui .detail-facts { margin-top: var(--u-sp-2); font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-faint); }
.undrawn-ui .detail-points { margin: var(--u-sp-3) 0 0; padding-left: 16px; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-airy); color: var(--u-muted); }
.undrawn-ui .detail-points li:last-child { color: var(--u-brown); }
.undrawn-ui .detail-foot { margin-top: var(--u-sp-4); padding-top: var(--u-sp-3); border-top: 1px solid #34435414; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: var(--u-faint); }
/* Collapsed by default so the rule sheet keeps its measured height at every
   viewport; one click exposes the phase table at densities with no inboard. */
.undrawn-ui .phase-detail { margin-top: var(--u-sp-3); font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-muted); }
.undrawn-ui .phase-detail[hidden] { display: none; }
.undrawn-ui .phase-detail summary { cursor: pointer; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-label); color: var(--u-brown); }
.undrawn-ui .phase-detail .phase-row { display: flex; justify-content: space-between; gap: 8px; padding: 3px 0; border-bottom: 1px solid #34435414; }
.undrawn-ui .phase-detail .phase-row code { font-family: ui-monospace, "SFMono-Regular", Menlo, monospace; font-size: calc(11px * var(--u-font-scale, 1)); }
.undrawn-ui .phase-detail .phase-row b { font-weight: 600; color: var(--u-ink); }
.undrawn-ui .phase-note-inline { margin-top: 8px; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-faint); }
.undrawn-ui .shortcut-detail { margin-top: 10px; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-airy); color: var(--u-muted); }
.undrawn-ui .shortcut-detail summary { cursor: pointer; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-label); color: var(--u-brown); }
.undrawn-ui .shortcut-detail > div { display: grid; grid-template-columns: 2em 1fr; gap: 10px; margin-top: 6px; }
.undrawn-ui .shortcut-detail strong { font-weight: 600; color: var(--u-ink); }
.undrawn-ui .guide-intro { margin: 8px 0 0; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: var(--u-brown); text-wrap: balance; }
/* The closing line floats over the 3D scene: it must never grow the fixed dock
   and must stay readable even when a large level leaves the rule plate no room. */
.undrawn-ui .ending { display: none; }
.undrawn-ui .ending.show { display: block; position: absolute; left: 24px; bottom: 100px; width: 272px; box-sizing: border-box; padding: var(--u-sp-3); background: #F7F4EEe6; border-left: 3px solid var(--u-gold); border-radius: 3px; font-size: calc(12px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: var(--u-ink); backdrop-filter: blur(6px); }
/* A solved level swaps the teaching plate for a closing plate. It consumes
   the whole leftover area (flex:1) instead of floating one small card in the
   middle of a blank half. Three density tiers keep it readable even when a
   large level leaves only a sliver of rail height. The lyrical ending stays in
   the 3D overlay, so the rail carries facts and navigation, never a repeat. */
.undrawn-ui .clear-card { display: none; }
.undrawn-ui .rail-note:not([data-mode="rule"]) .rule,
.undrawn-ui .rail-note:not([data-mode="rule"]) .rule-chip { display: none; }
.undrawn-ui .rail-note:not([data-mode="rule"]) .clear-card {
  display: flex; flex: 1 1 auto; min-height: 0; flex-direction: column; justify-content: space-between;
  box-sizing: border-box; margin: 12px 14px; padding: 16px 18px; overflow: hidden;
  background: #FFFFFFc4; border: 1px solid #D8B17B55; border-left: 3px solid var(--u-gold); border-radius: 4px;
}
.undrawn-ui .clear-head { display: flex; justify-content: space-between; align-items: baseline; }
.undrawn-ui .clear-title { font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-head); color: var(--u-amber-ink); }
.undrawn-ui .clear-tag { font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-label); color: var(--u-amber-ink); }
.undrawn-ui .clear-summary { display: none; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: var(--u-brown); letter-spacing: var(--u-track-meta); }
/* The compact tier's record is four labelled cells: a result the eye can scan,
   not a log line joined by dots. The tone carries the one judgement in it —
   amber when the page was solved at par, brown when it was not. */
.undrawn-ui .rail-note:is([data-mode="compact"],[data-mode="full"]) .clear-summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-top: 8px; }
.undrawn-ui .clear-metric-cell { display: flex; flex-direction: column; gap: 1px; min-width: 0; padding: 5px 7px; background: #D8B17B14; border-radius: 3px; }
.undrawn-ui .clear-metric-cell span { font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-label); color: var(--u-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.undrawn-ui .clear-metric-cell strong { font-size: calc(13px * var(--u-font-scale, 1)); font-weight: 600; line-height: 1.2; color: var(--u-ink); white-space: nowrap; }
.undrawn-ui .clear-metric-cell[data-tone="best"] strong { color: var(--u-amber-ink); }
.undrawn-ui .clear-metric-cell[data-tone="over"] strong { color: var(--u-brown); }
/* The middle of the closing plate shows the player's actual result: a sealed,
   read-only snapshot of the three drawings and the voxel count their
   intersection produced. Without it a full-height plate is just a white void. */
.undrawn-ui .clear-foot { padding-top: 12px; border-top: 1px solid #34435414; }
/* The par badge lives in the header: a whole extra line in the foot used to
   push "下一关" below the card's clipped bottom edge. */
.undrawn-ui .clear-par { font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-label); color: var(--u-amber-ink); white-space: nowrap; }
.undrawn-ui .clear-par[data-par="over"] { color: var(--u-soft); }
.undrawn-ui .clear-metric i { font-style: normal; color: var(--u-brown); }
.undrawn-ui .clear-goal { font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: var(--u-muted); }
.undrawn-ui .clear-next { margin-top: 7px; font-size: calc(12px * var(--u-font-scale, 1)); font-weight: 600; color: var(--u-amber-ink); }
/* One secondary action, and only while it is worth acting on: today's page
   while it is still waiting, otherwise a second attempt at the page just
   cleared. A dashed outline keeps it visibly below the primary line. */
.undrawn-ui .clear-hook { display: inline-block; margin-top: 6px; border: 1px dashed #D8B17B88; background: #D8B17B14; color: var(--u-amber-ink); border-radius: 3px; padding: 3px 9px; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); cursor: pointer; }
.undrawn-ui .clear-hook:hover { background: #D8B17B2e; }
.undrawn-ui .clear-hook[hidden] { display: none; }
.undrawn-ui .clear-share { display: inline-block; margin-top: 6px; margin-left: 6px; border: 1px solid #34435444; background: #FFFFFFb8; color: var(--u-muted); border-radius: 3px; padding: 3px 9px; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); cursor: pointer; }
.undrawn-ui .clear-share:hover { border-color: var(--u-amber); color: var(--u-amber-ink); }
.undrawn-ui .clear-share[hidden] { display: none; }
.undrawn-ui #clear-card[data-fit="slim"] .clear-share { margin-top: 3px; padding: 2px 7px; }
.undrawn-ui #clear-card[data-fit="slim"] .clear-hook { margin-top: 3px; padding: 2px 7px; }
.undrawn-ui .clear-mini { display: none; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-dense); color: var(--u-brown); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.undrawn-ui .rail-note[data-mode="compact"] .clear-card { margin: 8px 10px; padding: 10px 12px; }
.undrawn-ui .rail-note[data-mode="compact"] .clear-foot { padding-top: 0; border-top: 0; }
.undrawn-ui #clear-card[data-fit="slim"] { margin: 3px 8px; padding: 4px 10px; }
.undrawn-ui #clear-card[data-fit="slim"] .clear-body { display: none; }
.undrawn-ui #clear-card[data-fit="slim"] .clear-next { margin-top: 2px; }
.undrawn-ui #clear-card[data-fit="slim"] .clear-summary { gap: 4px; margin-top: 4px; }
.undrawn-ui #clear-card[data-fit="slim"] .clear-metric-cell { padding: 3px 6px; }
.undrawn-ui .rail-note[data-mode="mini"] { background: #D8B17B1a; border-top-color: #D8B17B55; }
.undrawn-ui .rail-note[data-mode="mini"] .clear-card { margin: 3px 6px; padding: 3px 9px; justify-content: center; background: transparent; border-color: #D8B17B33; }
.undrawn-ui .rail-note[data-mode="mini"] .clear-head,
.undrawn-ui .rail-note[data-mode="mini"] .clear-body,
.undrawn-ui .rail-note[data-mode="mini"] .clear-summary,
.undrawn-ui .rail-note[data-mode="mini"] .clear-ledger,
.undrawn-ui .rail-note[data-mode="mini"] .clear-foot { display: none; }
.undrawn-ui .rail-note[data-mode="mini"] .clear-mini { display: block; }
/* Empty readouts must not reserve vertical space in the fixed dock. */
.undrawn-ui .conflict:empty, .undrawn-ui .hint:empty { display: none; }
@media (max-height: 700px) {
  .undrawn-ui #sidebar { padding: 8px 12px 0; }
  .undrawn-ui .sidebar-scroll { margin-right: -6px; padding-right: 6px; }
  .undrawn-ui .brand-en { font-size: 16px; letter-spacing: .18em; display: inline; }
  .undrawn-ui .brand-cn { font-size: calc(11px * var(--u-font-scale, 1)); display: inline; margin-left: 8px; }
  .undrawn-ui .brand-tag { display: none; }

  .undrawn-ui #rule-toggle { padding: 1px 5px; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-dense); }
  .undrawn-ui #daily-open { padding: 1px 5px; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-dense); }
  .undrawn-ui #views { gap: 6px; }
  .undrawn-ui .view-head { margin-bottom: 3px; }
  .undrawn-ui .view-name { font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .view-sub { font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .dock { padding: 6px 0 8px; }
  .undrawn-ui .status-row { padding: 1px 0; }
  .undrawn-ui .conflict { margin-top: 3px; }
  .undrawn-ui .hint { margin-top: 2px; font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .stuck { margin-top: 2px; font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .stuck-head { font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .stuck-detail { font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .toast { bottom: 12px; font-size: calc(11px * var(--u-font-scale, 1)); }
  /* Top-align only when the card would overflow the plate: safe centre keeps
     the title out of the clipped top edge and centres the card whenever the
     plate is roomier than the card. Plain flex-start left a ~100px void under
     the card on a 690px-tall window, which read as a broken layout. */
  .undrawn-ui .rail-note { justify-content: safe center; }
  .undrawn-ui .rule-title { margin-bottom: 5px; }
  .undrawn-ui .formula { font-size: calc(11px * var(--u-font-scale, 1)); }
  /* Short viewports used to hide the legend and the explanation outright on
     EVERY level. Density tiers now handle the space without deleting rules. */
  .undrawn-ui .detail-formula { font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .rule-detail { padding: var(--u-sp-2) var(--u-sp-3); }
  .undrawn-ui .rule-detail-head { top: calc(-1 * var(--u-sp-2)); }
  /* At 500px tall the content-height sheet has ~389px of ceiling. Tighten the
     two section separators and the footer so L03's three rules still fit on
     ONE screen instead of forcing a 17px internal scroll. */
  .undrawn-ui .detail-section { margin: var(--u-sp-3) 0 var(--u-sp-1); padding-top: var(--u-sp-2); }
  .undrawn-ui .detail-foot { margin-top: var(--u-sp-3); padding-top: var(--u-sp-2); }
  .undrawn-ui .detail-formula { margin-top: var(--u-sp-2); }
  .undrawn-ui .ending.show { left: 14px; bottom: 66px; width: 240px; padding: 7px 10px; font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .feedback { left: 14px; bottom: 66px; width: 240px; padding: 6px 9px; }
  .undrawn-ui .feedback[data-conflict="true"],
  .undrawn-ui .feedback[data-stuck="true"] { top: 12px; left: 14px; bottom: auto; width: 260px; }
  .undrawn-ui .feedback[data-stuck="true"] { width: 286px; }
  .undrawn-ui .guide { top: 12px; left: 14px; width: 214px; padding: 8px 10px; }
  .undrawn-ui .anim-status { top: 12px; right: 14px; padding: 5px 8px; font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .guide li { font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); }
  .undrawn-ui .world-info, .undrawn-ui .pick-note { left: 14px; bottom: 12px; }
}
/* ---- B4: opening menu, level transition and ending curtain ---- */
/* The veil is a page, not a white flash: the sheet fades up while a warm light
   climbs from the lower edge and leaves through the top. The sheet is kept
   translucent and blurs what is under it, so the next drawing shows through
   instead of being washed out, and the light itself is never dimmed by the
   veil's own opacity. The light is the Refinement III block at the end of
   this sheet. */
.undrawn-ui .transition { position: absolute; inset: 0; z-index: 30; overflow: hidden; background: linear-gradient(180deg, #34435412 0%, #34435400 28%, #34435400 74%, #3443540e 100%); background-color: #F7F4EE00; opacity: 0; visibility: hidden; pointer-events: none; }
.undrawn-ui .transition.show { opacity: 1; visibility: visible; animation: undrawn-page-veil .56s linear both; }
@keyframes undrawn-page-veil {
  0%   { background-color: #F7F4EE00; backdrop-filter: blur(0); }
  14%  { background-color: #F7F4EEa8; backdrop-filter: blur(2px); }
  70%  { background-color: #F7F4EEbc; backdrop-filter: blur(2px); }
  100% { background-color: #F7F4EE00; backdrop-filter: blur(0); }
}
.undrawn-ui .menu, .undrawn-ui .ending-screen { position: absolute; inset: 0; z-index: 40; display: flex; align-items: center; justify-content: center; padding: 20px; box-sizing: border-box; background: #F7F4EEe6; backdrop-filter: blur(10px); pointer-events: auto; }
.undrawn-ui .menu[hidden], .undrawn-ui .ending-screen[hidden] { display: none; }
.undrawn-ui .menu-card, .undrawn-ui .ending-card { width: min(460px, 100%); max-height: 100%; overflow-y: auto; box-sizing: border-box; padding: 26px 30px; background: var(--u-white); border: 1px solid #34435433; border-top: 3px solid var(--u-gold); border-radius: 5px; box-shadow: 0 18px 48px #34435433; }
/* A dialog that scrolls must SAY so: macOS overlay scrollbars vanish until the
   pointer moves, which left the expanded level list looking clipped. A thin
   paper-toned bar is always visible when the card has more to show. */
.undrawn-ui .menu-card { scrollbar-width: thin; scrollbar-color: #34435440 transparent; }
.undrawn-ui .menu-card::-webkit-scrollbar { width: 8px; }
.undrawn-ui .menu-card::-webkit-scrollbar-thumb { background: #34435440; border-radius: 4px; }
.undrawn-ui .menu-card::-webkit-scrollbar-track { background: transparent; }
.undrawn-ui .menu-brand { font-size: 26px; font-weight: 700; letter-spacing: .26em; color: var(--u-ink); }
.undrawn-ui .menu-brand span { font-size: calc(14px * var(--u-font-scale, 1)); letter-spacing: .3em; color: var(--u-faint); margin-left: 8px; }
.undrawn-ui .ending-body { margin-top: 10px; font-size: calc(12px * var(--u-font-scale, 1)); line-height: var(--u-lead-airy); color: var(--u-muted); text-wrap: pretty; }
.undrawn-ui .menu-actions, .undrawn-ui .ending-actions { display: grid; gap: 8px; margin-top: 22px; }
.undrawn-ui .menu-actions button, .undrawn-ui .ending-actions button, .undrawn-ui .menu-level { box-sizing: border-box; width: 100%; border: 1px solid #34435444; background: #FFFFFFb8; color: var(--u-ink); border-radius: 3px; padding: 9px 12px; font-size: calc(12px * var(--u-font-scale, 1)); text-align: center; cursor: pointer; }
.undrawn-ui .menu-actions button:hover:not(:disabled), .undrawn-ui .ending-actions button:hover, .undrawn-ui .menu-level.unfinished { border-color: #487570; }
.undrawn-ui .menu-level.unfinished::after {
  content: '续'; position: absolute; top: 3px; right: 5px; font-size: 11px; color: #21625C; font-weight: 600;
}
.undrawn-ui .menu-level:hover { border-color: var(--u-amber); background: #D8B17B1f; }
.undrawn-ui .menu-actions button:disabled { opacity: .45; cursor: default; }
.undrawn-ui .menu-actions .menu-primary, .undrawn-ui .ending-actions .menu-primary { background: var(--u-ink); color: var(--u-paper); border-color: var(--u-ink); font-weight: 600; }
/* The shared hover above outranks the primary fill: it washed the dark button
   to pale amber while the label stayed paper-white, so the text vanished on
   mouseover. Keep the primary dark; the gold border and lift still signal it. */
.undrawn-ui .menu-actions .menu-primary:hover:not(:disabled), .undrawn-ui .ending-actions .menu-primary:hover { background: var(--u-ink); }
.undrawn-ui .menu-actions button[hidden] { display: none; }
/* Three columns: fifteen pages are eight rows in two columns, which pushed the
   daily block, the settings and the key hints out of a 720px window. Five rows
   keep the whole record on one screen. */
.undrawn-ui .menu-level-list { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-top: 10px; }
.undrawn-ui .menu-level-list[hidden] { display: none; }
.undrawn-ui .menu-level { font-size: calc(11px * var(--u-font-scale, 1)); padding: 7px 8px; }
.undrawn-ui .menu-level.cleared { border-color: var(--u-gold); color: var(--u-brown); }
/* A flawless page (par AND no hint) is the mastery mark: a gold corner. */
.undrawn-ui .menu-level.flawless { box-shadow: inset 0 -2px 0 var(--u-amber); font-weight: 600; }
.undrawn-ui .menu-level.cleared::after { content: ' ✓'; color: var(--u-amber-ink); }
/* The daily block is the reason to come back tomorrow, so it gets its own
   band instead of hiding among the settings: date + tier on one line, the
   streak state in words, then the two ways into a generated page. */
.undrawn-ui .menu-daily { margin-top: 16px; padding: 12px 14px; border: 1px solid #34435426; border-left: 3px solid var(--u-gold); border-radius: 3px; background: #D8B17B12; }
.undrawn-ui .menu-daily-date { font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); color: var(--u-brown); }
.undrawn-ui .menu-daily-status { margin-top: 6px; font-size: calc(11px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: var(--u-muted); }
/* The week strip is the daily's promise made visible: seven cells, one per
   day, each carrying its tier so the difficulty arc can be read at a glance.
   A cleared day turns amber and shows its rewrite count; today keeps an
   underline so the player knows which cell is theirs. */
.undrawn-ui .menu-week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; margin-top: 10px; }
.undrawn-ui .week-day {
  display: flex; flex-direction: column; align-items: center; gap: 3px;
  padding: 5px 2px 6px; border: 1px solid #2B3A4A26; border-radius: 3px;
  background: #FFFFFF9c; box-sizing: border-box; font: inherit; color: inherit; cursor: pointer;
}
.undrawn-ui .week-day:hover:not(:disabled) { border-color: var(--u-amber); background: #D8B17B26; }
.undrawn-ui .week-day:disabled { cursor: default; opacity: .58; }
.undrawn-ui .week-day b { font-size: calc(11px * var(--u-font-scale, 1)); font-weight: 600; line-height: 1; color: var(--u-muted); }
.undrawn-ui .week-day i { font-style: normal; font-size: calc(11px * var(--u-font-scale, 1)); line-height: 1; color: var(--u-faint); white-space: nowrap; }
.undrawn-ui .week-day[data-state="done"] { border-color: #D8B17B99; background: #D8B17B26; }
.undrawn-ui .week-day[data-state="done"] b { color: var(--u-amber-ink); }
.undrawn-ui .week-day[data-state="done"] i { color: var(--u-amber-ink); font-weight: 600; }
.undrawn-ui .week-day[data-state="mended"] { border-color: #D8B17B88; border-style: dashed; background: #D8B17B14; }
.undrawn-ui .week-day[data-state="mended"] i { color: var(--u-amber-ink); }
.undrawn-ui .week-day[data-state="missed"] { background: transparent; border-style: dashed; }
.undrawn-ui .week-day[data-state="missed"] i { opacity: .7; }
.undrawn-ui .week-day[data-today="true"] { border-color: var(--u-amber); box-shadow: inset 0 -2px 0 var(--u-amber); }
.undrawn-ui .menu-week-summary { margin-top: 6px; font-size: calc(11px * var(--u-font-scale, 1)); line-height: 1.4; color: var(--u-faint); }
.undrawn-ui .menu-archive { margin-top: 8px; }
.undrawn-ui .menu-archive summary { font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-brown); cursor: pointer; }
.undrawn-ui .menu-archive-list { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; margin-top: 7px; }
.undrawn-ui .menu-archive-list button { min-height: 32px; border: 1px solid #34435433; border-radius: 3px; background: #FFFFFFb8; color: var(--u-muted); font-size: calc(11px * var(--u-font-scale, 1)); cursor: pointer; }
.undrawn-ui .menu-archive-list button.done { border-color: #D8B17B99; background: #D8B17B26; color: var(--u-amber-ink); }
.undrawn-ui .menu-archive-list button:hover { border-color: var(--u-amber); }
.undrawn-ui .menu-daily-go { box-sizing: border-box; width: 100%; margin-top: 10px; border: 1px solid var(--u-amber); background: #FFFFFFd8; color: var(--u-amber-ink); border-radius: 3px; padding: 9px 12px; font-size: calc(12px * var(--u-font-scale, 1)); font-weight: 600; cursor: pointer; }
.undrawn-ui .menu-daily-go:hover { background: #D8B17B2e; }
.undrawn-ui .menu-practice { display: flex; align-items: center; gap: 6px; margin-top: 10px; }
.undrawn-ui .menu-practice-label { font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-faint); margin-right: auto; }
.undrawn-ui .menu-practice button { box-sizing: border-box; border: 1px solid #34435444; background: #FFFFFFb8; color: var(--u-ink); border-radius: 3px; padding: 5px 10px; font-size: calc(11px * var(--u-font-scale, 1)); cursor: pointer; }
.undrawn-ui .menu-practice button:hover { border-color: var(--u-amber); background: #D8B17B1f; }
.undrawn-ui .menu-practice button.done { border-color: #D8B17B99; background: #D8B17B26; color: var(--u-amber-ink); }
.undrawn-ui .menu-settings { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; margin-top: 18px; padding-top: 14px; border-top: 1px solid #34435414; font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-muted); }
.undrawn-ui .menu-settings label { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; }
.undrawn-ui .menu-stats, .undrawn-ui .ending-stats { margin-top: 12px; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); color: var(--u-faint); }
/* The record is a stat grid, not a paragraph: each fact keeps its own cell so
   the eye can find the one number it came for, and the number is the ink. */
.undrawn-ui .menu-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 5px 18px; margin-top: 14px; }
.undrawn-ui .ending-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px 14px; margin-top: 16px; }
.undrawn-ui .ending-headline { grid-column: 1 / -1; font-size: calc(12px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); color: var(--u-ink); }
.undrawn-ui .stat-cell { min-width: 0; }
.undrawn-ui .stat-cell strong { font-weight: 600; color: var(--u-brown); }
/* A paused world cannot accept input. */
.undrawn-ui .pause-veil { position: absolute; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; padding: 20px; box-sizing: border-box; background: #F7F4EEd9; backdrop-filter: blur(6px); pointer-events: auto; cursor: default; }
.undrawn-ui .pause-veil[hidden] { display: none; }
.undrawn-ui .pause-card { display: grid; gap: 6px; justify-items: center; padding: 18px 28px; background: var(--u-white); border: 1px solid #34435433; border-top: 3px solid var(--u-gold); border-radius: 5px; box-shadow: 0 12px 32px #34435424; }
.undrawn-ui .pause-card b { font-size: 16px; letter-spacing: var(--u-track-label); color: var(--u-ink); }
.undrawn-ui .pause-card span { font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-faint); }
.undrawn-ui .ending-kicker { font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: .22em; color: var(--u-amber-ink); }
.undrawn-ui .ending-title { margin-top: 12px; font-size: 26px; letter-spacing: var(--u-track-label); color: var(--u-ink); }
@media (max-height: 700px) {
  .undrawn-ui .menu-card, .undrawn-ui .ending-card { padding: 16px 20px; }
  .undrawn-ui .menu-card { padding-bottom: 30px; }
  .undrawn-ui .menu-brand { font-size: 20px; }
  .undrawn-ui .menu-actions, .undrawn-ui .ending-actions { margin-top: 14px; gap: 6px; }
  .undrawn-ui .ending-title { font-size: 20px; }
}
/* Placed AFTER the base rules on purpose: on a phone-width rail the nowrap
   formula was clipped by the card's overflow:hidden, and the 4-character
   dock labels were clipped once the rail lost ~70px to the rebalanced grid.
   The rail-note selectors here are more specific than the density tiers so
   the tighter rhythm applies to full AND compact/tight/mini plates. */
@media (max-width: 560px) {
  .undrawn-ui .formula, .undrawn-ui .detail-formula { white-space: normal; overflow-wrap: normal; font-size: calc(11px * var(--u-font-scale, 1)); }
  /* A phone card is ~300px wide: three columns would clip "04 未绘之物 ✓". */
  .undrawn-ui .menu-level-list { grid-template-columns: 1fr 1fr; }
  .undrawn-ui .menu-stats { grid-template-columns: 1fr; }
  /* Two 95px columns turned every legend entry into two lines. One column
     costs four rows in a scrollable sheet and reads as a list again. */
  .undrawn-ui .detail-legend { grid-template-columns: 1fr; }
  .undrawn-ui .detail-legend span { white-space: nowrap; }
  /* The toast's own base rule sits later in the sheet, so this override has to
     live here or it loses on equal specificity: with the desktop 40% cap the
     223px strip squeezed "第 03 关 · 未绘之物" into three centred lines. */
  .undrawn-ui .toast { left: 8px; right: 8px; bottom: 12px; max-width: none; padding: 6px 10px; font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .rail-note .rule,
  .undrawn-ui .rail-note[data-density="compact"] .rule,
  .undrawn-ui .rail-note[data-density="tight"] .rule,
  .undrawn-ui .rail-note[data-density="mini"] .rule { margin: 0 var(--u-sp-2); padding: var(--u-sp-2) var(--u-sp-3); }
  .undrawn-ui .rule-title { gap: var(--u-sp-1); font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-meta); white-space: nowrap; margin-bottom: var(--u-sp-2); }
  .undrawn-ui .rail-note .legend,
  .undrawn-ui .rail-note[data-density="compact"] .legend,
  .undrawn-ui .rail-note[data-density="tight"] .legend,
  .undrawn-ui .rail-note[data-density="mini"] .legend { margin-top: var(--u-sp-2); gap: var(--u-sp-1) var(--u-sp-2); }
  .undrawn-ui .rule-goal,
  .undrawn-ui .rail-note[data-density="compact"] .rule-goal,
  .undrawn-ui .rail-note[data-density="tight"] .rule-goal,
  .undrawn-ui .rail-note[data-density="mini"] .rule-goal { margin-top: var(--u-sp-2); padding-top: var(--u-sp-2); }
  .undrawn-ui .rule-points { line-height: var(--u-lead-body); }
  .undrawn-ui .rail-note[data-density="compact"] .rule-headline,
  .undrawn-ui .rail-note[data-density="tight"] .rule-headline { margin-top: var(--u-sp-1); }
  /* Two-column view panels cannot fit both the name and the full axis/colour
     caption. Truncate with an ellipsis instead of a hard clip at the rail edge,
     keeping the view name intact. */
  .undrawn-ui .view-head { gap: var(--u-sp-1); max-width: none; }
  .undrawn-ui .view-name { flex: 0 0 auto; }
  .undrawn-ui .view-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  /* max-content columns let the nowrap axis caption push #views ~9px wider
     than the rail, hard-clipping the rightmost caption. Split the REAL rail
     width instead; the caption ellipsis absorbs whatever is left over. */
  .undrawn-ui #views { gap: var(--u-sp-1); }
  .undrawn-ui #views.layout-b { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

/* ---- Refinement: an atlas, not a dashboard ------------------------------
   Decoration ONLY. Every pseudo-element is absolutely positioned, and the
   shadows, gradients and transitions below never change padding, margin,
   font-size, grid tracks or border widths. That keeps the measured density
   tiers, the anti-clipping geometry and the 4px spacing scale exactly where
   the acceptance suite found them. */
.undrawn-ui { --u-ease: cubic-bezier(.22, .68, .24, 1); }
/* Faint blueprint grid and a warm top wash turn the flat rail into a sheet
   of drawing paper; an inset gold hairline reads as a bound page edge. */
.undrawn-ui #sidebar {
  background-color: #F7F4EEF2;
  background-image:
    linear-gradient(180deg, #FFFFFFa6 0%, #FFFFFF00 132px),
    repeating-linear-gradient(0deg, #34435407 0 1px, #34435400 1px 22px),
    repeating-linear-gradient(90deg, #34435407 0 1px, #34435400 1px 22px);
  box-shadow: inset 1px 0 0 #D8B17B80, inset 9px 0 16px -14px #3443543d,
    -12px 0 28px -24px #16293B66;
}
.undrawn-ui .brand { position: relative; }
.undrawn-ui .brand::before {
  content: 'ATLAS · VOL. 01'; position: absolute; right: 0; top: 3px;
  font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: var(--u-track-head); color: var(--u-faint); white-space: nowrap;
}
.undrawn-ui .brand-en { color: var(--u-deep); text-shadow: 0 1px 0 #FFFFFFcc; }
.undrawn-ui .brand-cn { color: var(--u-brown); }
.undrawn-ui .brand-tag { position: relative; }
.undrawn-ui .brand-tag::after {
  content: ''; position: absolute; left: 0; right: 0; bottom: -6px; height: 1px;
  background: linear-gradient(90deg, #D8B17Bcc 0 26px, #3443541f 26px 62%, #34435400 100%);
}
/* Opening and ending curtains sit on the same blueprint paper, with a soft
   centre light and engraved corner marks around the page. */
.undrawn-ui .menu, .undrawn-ui .ending-screen {
  background-color: #F7F4EEe6;
  background-image:
    radial-gradient(ellipse 62% 62% at 50% 46%, #FFFFFFb8 0%, #FFFFFF00 100%),
    repeating-linear-gradient(0deg, #34435408 0 1px, #34435400 1px 28px),
    repeating-linear-gradient(90deg, #34435408 0 1px, #34435400 1px 28px);
}
.undrawn-ui .menu::before {
  content: ''; position: absolute; inset: 26px; pointer-events: none; color: #3443542e;
  background:
    linear-gradient(currentColor, currentColor) left top / 22px 1px no-repeat,
    linear-gradient(currentColor, currentColor) left top / 1px 22px no-repeat,
    linear-gradient(currentColor, currentColor) right top / 22px 1px no-repeat,
    linear-gradient(currentColor, currentColor) right top / 1px 22px no-repeat,
    linear-gradient(currentColor, currentColor) left bottom / 22px 1px no-repeat,
    linear-gradient(currentColor, currentColor) left bottom / 1px 22px no-repeat,
    linear-gradient(currentColor, currentColor) right bottom / 22px 1px no-repeat,
    linear-gradient(currentColor, currentColor) right bottom / 1px 22px no-repeat;
}
/* A viewfinder in the 3D area plus a very light vignette: the white voxels
   gain depth without touching the engine's materials or camera. */
.undrawn-ui #world-area::before {
  content: ''; position: absolute; inset: 0; pointer-events: none;
  background: radial-gradient(ellipse 78% 72% at 46% 44%, #FFFFFF00 48%, #16293B0d 100%);
}
.undrawn-ui #world-area::after {
  content: ''; position: absolute; inset: 14px; pointer-events: none; color: #2A3B4D70;
  background:
    linear-gradient(currentColor, currentColor) left top / 17px 1px no-repeat,
    linear-gradient(currentColor, currentColor) left top / 1px 17px no-repeat,
    linear-gradient(currentColor, currentColor) right top / 17px 1px no-repeat,
    linear-gradient(currentColor, currentColor) right top / 1px 17px no-repeat,
    linear-gradient(currentColor, currentColor) left bottom / 17px 1px no-repeat,
    linear-gradient(currentColor, currentColor) left bottom / 1px 17px no-repeat,
    linear-gradient(currentColor, currentColor) right bottom / 17px 1px no-repeat,
    linear-gradient(currentColor, currentColor) right bottom / 1px 17px no-repeat;
}
/* Three layers of shadow instead of one: contact, ambient and an engraved
   top highlight. The same recipe scales from the small HUD cards to the menu. */
.undrawn-ui :is(.guide, .anim-status, .feedback, .ending.show, .rule, .clear-card) {
  box-shadow: 0 1px 2px #3443540f, 0 8px 22px #34435414, inset 0 1px 0 #FFFFFFd9;
}
.undrawn-ui :is(.rule-inboard, .phase-hint) {
  box-shadow: 0 2px 6px #34435414, 0 10px 26px #3443541f, inset 0 1px 0 #FFFFFFe6;
}
.undrawn-ui .rule-detail {
  box-shadow: 0 2px 4px #34435412, 0 16px 42px #3443542e, inset 0 1px 0 #FFFFFFe6;
}
.undrawn-ui .menu-card, .undrawn-ui .ending-card {
  position: relative;
  box-shadow: 0 2px 6px #34435412, 0 22px 56px #34435433, inset 0 1px 0 #FFFFFF;
  animation: undrawn-fade .38s var(--u-ease) both;
}
@keyframes undrawn-fade { from { opacity: 0; } to { opacity: 1; } }
.undrawn-ui .toast { box-shadow: 0 8px 24px #16293B3d, inset 0 1px 0 #FFFFFF2e; }
/* An inset printing frame and a small vermilion seal give the title page a
   physical, collected-object feel. Both are outside the content box. */
.undrawn-ui .menu-card::before, .undrawn-ui .ending-card::before {
  content: ''; position: absolute; inset: 7px; pointer-events: none;
  border: 1px solid #34435417; border-radius: 2px;
}
.undrawn-ui .menu-card::after {
  content: '未 绘'; position: absolute; right: 26px; top: 22px;
  writing-mode: vertical-rl; font-size: calc(11px * var(--u-font-scale, 1)); letter-spacing: .22em;
  color: #B4664E; background: #B4664E0a; border: 1px solid #B4664E80;
  border-radius: 2px; padding: 7px 4px; transform: rotate(-3deg); pointer-events: none;
}
.undrawn-ui .ending-title { position: relative; }
.undrawn-ui .ending-title::after {
  content: ''; position: absolute; left: 0; bottom: -9px; width: 96px; height: 1px;
  background: linear-gradient(90deg, var(--u-gold), #D8B17B00);
}
/* Section rules fade out instead of ending in a hard grey full-width stroke. */
.undrawn-ui :is(.detail-section, .detail-foot, .rule-goal, .clear-ledger, .clear-foot, .menu-settings) {
  border-image: linear-gradient(90deg, #D8B17B80, #3443541f 42%, #34435400 100%) 1;
}
.undrawn-ui .rule-title { position: relative; }
.undrawn-ui .rule-title::after {
  content: ''; position: absolute; left: 0; right: 0; bottom: -5px; height: 1px;
  background: linear-gradient(90deg, #D8B17B99 0 24px, #3443541a 24px 58%, #34435400 100%);
}
.undrawn-ui .rule-title em, .undrawn-ui .micro-head em { box-shadow: inset 0 0 0 1px #D8B17B66; }
.undrawn-ui .formula { color: var(--u-deep); text-shadow: 0 1px 0 #FFFFFF; }
.undrawn-ui .swatch { box-shadow: inset 0 1px 0 #FFFFFFb8, 0 1px 2px #3443541a; }
/* Dot-matrix drafting paper behind the three sheets, and a raised highlight
   on every pixel. The ON cell keeps its inset ring, a non-colour cue. */
.undrawn-ui .pixel-grid {
  background-color: #3443540a;
  background-image: radial-gradient(#3443541f .6px, #34435400 .6px);
  background-size: 8px 8px;
  box-shadow: inset 0 0 0 1px #34435412, 0 1px 3px #3443540d;
}
.undrawn-ui .pixel { box-shadow: inset 0 1px 0 #FFFFFFcc; }
.undrawn-ui .pixel.on {
  box-shadow: inset 0 0 0 2px #34435455, inset 0 1px 0 #FFFFFF4d, 0 1px 3px #34435424;
}
.undrawn-ui :is(.par-readout strong, .clear-metric strong) { font-variant-numeric: tabular-nums; }
.undrawn-ui .menu-actions .menu-primary,
.undrawn-ui .ending-actions .menu-primary {
  background-image: linear-gradient(180deg, #FFFFFF22 0%, #FFFFFF00 52%, #00000018 100%);
  box-shadow: inset 0 1px 0 #FFFFFF33, 0 2px 7px #3443542b;
}

/* A book face for the masthead and the two curtains. The stack is entirely
   system fonts (no network assets); Latin falls to Iowan/Palatino and CJK to
   Songti, which is what gives the title page its printed-atlas character.
   Body copy stays on the UI sans for small-size legibility. */
.undrawn-ui {
  --u-serif: "Iowan Old Style", "Palatino Linotype", "Songti SC", "STSong", Georgia, serif;
}
.undrawn-ui :is(.brand-en, .brand-cn, .brand-tag, .menu-brand,
  .ending-kicker, .ending-title) { font-family: var(--u-serif); }
/* The closing plate earns a hairline at its top edge: with the gold left
   border it reads as a mounted print rather than a plain white box. */
.undrawn-ui .clear-card { position: relative; }
.undrawn-ui .clear-card::before {
  content: ''; position: absolute; left: 0; right: 0; top: 0; height: 1px;
  background: linear-gradient(90deg, var(--u-gold), #D8B17B55 38%, #D8B17B00 100%);
  pointer-events: none;
}
/* Small viewports keep the content rules: no extra eyebrow, no seal, no view
   finder competing with the 223px 3D strip. */
@media (max-width: 560px) {
  .undrawn-ui .brand::before, .undrawn-ui .menu-card::after { display: none; }
  .undrawn-ui .menu::before { inset: 12px; }
  .undrawn-ui #world-area::after { inset: 8px; }
}

/* ---- Refinement II: paper fibres, wet ink and instrument marks ----------
   Same contract as the first refinement: decoration only. Fibres sit under
   the blueprint grid, ink washes ride on the existing pixel colours, every
   new mark is a pseudo-element, and nothing here changes a measured value. */
.undrawn-ui { --u-tick: #2A3B4D33; }
/* A 33-degree hairline gives the sheet a pressed-paper tooth. Keeping it as
   the LAST background layer puts it underneath the blueprint grid, so even
   the tight density tiers stay quiet. */
.undrawn-ui #sidebar {
  background-image:
    linear-gradient(180deg, #FFFFFFa6 0%, #FFFFFF00 132px),
    repeating-linear-gradient(0deg, #34435407 0 1px, #34435400 1px 22px),
    repeating-linear-gradient(90deg, #34435407 0 1px, #34435400 1px 22px),
    repeating-linear-gradient(33deg, #34435405 0 1px, #34435400 1px 6px);
}
.undrawn-ui .menu, .undrawn-ui .ending-screen {
  background-image:
    radial-gradient(ellipse 62% 62% at 50% 46%, #FFFFFFb8 0%, #FFFFFF00 100%),
    repeating-linear-gradient(0deg, #34435408 0 1px, #34435400 1px 28px),
    repeating-linear-gradient(90deg, #34435408 0 1px, #34435400 1px 28px),
    repeating-linear-gradient(33deg, #34435405 0 1px, #34435400 1px 6px);
}
/* Lit pixels are ink pressed into paper, not flat colour fills. The locked
   hatch gains a fine dot screen, like a screened printing plate. */
.undrawn-ui :is(.pixel.on, .pixel.on.editable, .pixel.fixed-on:not(.on)) {
  background-image: linear-gradient(148deg, #FFFFFF3d 0%, #FFFFFF00 44%, #16293B1c 100%);
}
.undrawn-ui .pixel.locked {
  background-image:
    repeating-linear-gradient(135deg, #34435408 0 3px, #34435411 3px 6px),
    radial-gradient(#34435417 .6px, #34435400 .6px);
  background-size: auto, 6px 6px;
}
.undrawn-ui .axis-label { font-variant-numeric: tabular-nums; color: #9aa4ae; }
/* Two hairline rulers turn the viewfinder into an engineering plate. They
   are extra background layers, so all eight corner marks stay intact. */
.undrawn-ui #world-area::after {
  background:
    linear-gradient(currentColor, currentColor) left top / 17px 1px no-repeat,
    linear-gradient(currentColor, currentColor) left top / 1px 17px no-repeat,
    linear-gradient(currentColor, currentColor) right top / 17px 1px no-repeat,
    linear-gradient(currentColor, currentColor) right top / 1px 17px no-repeat,
    linear-gradient(currentColor, currentColor) left bottom / 17px 1px no-repeat,
    linear-gradient(currentColor, currentColor) left bottom / 1px 17px no-repeat,
    linear-gradient(currentColor, currentColor) right bottom / 17px 1px no-repeat,
    linear-gradient(currentColor, currentColor) right bottom / 1px 17px no-repeat,
    repeating-linear-gradient(0deg, var(--u-tick) 0 1px, #2A3B4D00 1px 12px) left top / 4px 100% no-repeat,
    repeating-linear-gradient(90deg, var(--u-tick) 0 1px, #2A3B4D00 1px 12px) left bottom / 100% 4px no-repeat;
}
/* A small ivory scale rule above the camera readout, matching the rulers. */
.undrawn-ui .world-info::before {
  content: ''; position: absolute; left: 0; bottom: calc(100% + 7px);
  width: 72px; height: 5px; pointer-events: none;
  background:
    repeating-linear-gradient(90deg, #F6F1E570 0 1px, #F6F1E500 1px 12px),
    linear-gradient(#F6F1E570, #F6F1E570) left bottom / 100% 1px no-repeat;
}
/* Uniform numerals: the atlas never lets a 1 dance while the counter ticks.
   Only the roomy closing-plate figures take the book serif. */
.undrawn-ui :is(.status-row, .page-header, .rule-facts, .clear-par, .menu-stats,
  .ending-stats, .world-readout, .menu-level, .par-readout,
  .clear-metrics, .clear-summary, .clear-stats) { font-variant-numeric: tabular-nums; }
.undrawn-ui :is(.clear-metric strong, .clear-level) {
  font-family: var(--u-serif); font-variant-numeric: lining-nums tabular-nums;
}
/* A thin brass scrollbar replaces the chunky system one. */
.undrawn-ui .sidebar-scroll { scrollbar-width: thin; scrollbar-color: #D8B17B99 #34435408; }
.undrawn-ui .sidebar-scroll::-webkit-scrollbar { width: 6px; }
.undrawn-ui .sidebar-scroll::-webkit-scrollbar-track { background: #34435408; border-radius: 3px; }
.undrawn-ui .sidebar-scroll::-webkit-scrollbar-thumb { background: #D8B17B99; border-radius: 3px; }
.undrawn-ui .sidebar-scroll::-webkit-scrollbar-thumb:hover { background: #BA7517cc; }
/* Pressed-paper tooth on every control, merged into the primary gradient
   rather than replacing it. */
.undrawn-ui :is(.menu-actions button, .ending-actions button,
  .menu-level) {
  background-image: repeating-linear-gradient(48deg, #34435406 0 1px, #34435400 1px 5px);
}
.undrawn-ui :is(.menu-actions .menu-primary, .ending-actions .menu-primary) {
  background-image:
    linear-gradient(180deg, #FFFFFF22 0%, #FFFFFF00 52%, #00000018 100%),
    repeating-linear-gradient(48deg, #FFFFFF0d 0 1px, #FFFFFF00 1px 5px);
}

@media (max-width: 560px) {
  /* The 223px 3D strip keeps its corner marks but drops the ruler ticks and
     the small scale bar: at that width they read as noise, not precision. */
  .undrawn-ui { --u-tick: #2A3B4D00; }
  .undrawn-ui .world-info::before { display: none; }
}
/* At tablet widths the rail is wide enough for the full 14px formula but not
   quite wide enough to hold it on one line: the tail ("∧ S(z,y)") spilled past
   the card. Keep the formula on one line as designed, just at the same 11px
   the short-viewport tier already uses. Width-gated, not height-gated: a tall
   820px tablet has no height reason to shrink it yet still needs the room. */
@media (min-width: 561px) and (max-width: 900px) {
  .undrawn-ui .formula { font-size: calc(11px * var(--u-font-scale, 1)); }
  /* At these widths the rail takes ~53% of the window, leaving the 3D strip
     under ~440px. The full-size compass (122px) plus the guide (214px) then
     cover most of its top edge and sit over the voxel subject. Shrink the
     compass, the only orientation cue; the guide keeps its measured size
     because narrowing it only wraps the same text into more lines. */
  .undrawn-ui .compass { right: 14px; top: 56px; width: 104px; padding: 7px 8px 6px; }
  .undrawn-ui .compass-foot { font-size: calc(11px * var(--u-font-scale, 1)); }
  .undrawn-ui .world-info { left: 14px; max-width: min(300px, 60%); }
}
/* On a ~390px phone the five nowrap dock buttons were forced into 34px slots
   that cut "改写世界" to "改写世" and glued "复位视角 / 跳关" together. Let them
   wrap into two rows (3 + 2) with a floor wide enough for four CJK glyphs. The
   dock is flex:0 0 auto and the sheet above it scrolls, so the extra row costs
   scroll space, not clipped controls. */
@media (max-width: 420px) {
}

/* ---- Refinement III: the light that climbs through a page turn ----------
   Same contract as the two passes above: decoration only, nothing here
   changes a padding, margin, font-size, gap, grid track or border width.
   The light is a pseudo-element on the existing veil, so the DOM keeps its
   single child and the veil keeps swallowing no input. */
.undrawn-ui .transition::before {
  content: ''; position: absolute; left: -8%; right: -8%; top: 0; height: 30%;
  pointer-events: none; opacity: 0; transform: translateY(300%);
  background: linear-gradient(180deg,
    #FFFFFF00 0%, #FFFFFF4d 14%, #FFFFFFd9 32%, #FFFFFFff 41.2%,
    #FFFFFFff 41.9%, #D8B17Bcc 42.3%, #BA75174a 42.9%,
    #34435417 44.4%, #EFE6D480 50%, #F5EFE266 66%, #FFFFFF00 100%);
}
/* The band is 30% of the page tall, so 300% parks its bright core just below
   the lower edge and -140% sends the whole band out through the top: the
   light keeps travelling instead of stopping at the frame. That leaves 76% of
   the travel ON the page, which is what makes the climb readable; the bright
   core sits at 42% of the band (above centre) with a long warm trail
   underneath, the residue of the light that has already passed. */
.undrawn-ui .transition.show::before {
  animation: undrawn-page-light .56s cubic-bezier(.4, .12, .5, 1) both;
}
@keyframes undrawn-page-light {
  0%   { opacity: 0;   transform: translateY(300%); }
  8%   { opacity: .9; }
  24%  { opacity: 1; }
  76%  { opacity: .95; }
  100% { opacity: 0;   transform: translateY(-140%); }
}
/* Once the light has reached the upper part of the page it leaves the sheet
   itself brighter for a moment, and a trace of gold settles at the bottom. */
.undrawn-ui .transition::after {
  content: ''; position: absolute; inset: 0; pointer-events: none; opacity: 0;
  background:
    radial-gradient(ellipse 92% 58% at 50% 18%, #FFFFFFd9 0%, #FFFFFF00 74%),
    linear-gradient(180deg, #FFFFFF00 62%, #D8B17B1a 100%);
}
.undrawn-ui .transition.show::after { animation: undrawn-page-glow .56s ease-out both; }
@keyframes undrawn-page-glow { 0%, 100% { opacity: 0; } 30% { opacity: .5; } 62% { opacity: .26; } }

/* Roomy desktop rule plates keep the atlas character without shrinking the
   actual reading text. Short viewports and every compact tier stay untouched. */
@media (min-width: 561px) and (min-height: 701px) {
  .undrawn-ui .view-name { font-weight: 700; }
  .undrawn-ui .view-sub { color: var(--u-muted); }
  .undrawn-ui .rail-note[data-density="full"] .rule-title {
    margin-bottom: 8px; font-size: calc(12px * var(--u-font-scale, 1)); font-weight: 600;
  }
  .undrawn-ui .rail-note[data-density="full"] .formula-note,
  .undrawn-ui .rail-note[data-density="full"] .legend,
  .undrawn-ui .rail-note[data-density="full"] .rule-goal,
  .undrawn-ui .rail-note[data-density="full"] .rule-points {
    font-size: calc(12px * var(--u-font-scale, 1)); color: var(--u-muted);
  }
  .undrawn-ui .rail-note[data-density="full"] .rule-points { line-height: 1.55; }
}

/* Phone layout: keep the 3D preview on top and give the editor the full width.
   One focused sheet makes 44px targets possible even for the 7x7 levels. */
.undrawn-ui .mobile-view-tabs { display: none; }
.undrawn-ui .view-panel[hidden] { display: none !important; }
@media (max-width: 560px) {
  /* fitMobileSplit() measures the focused sheet and hands the 3D strip the
     height that leaves, so a 7x7 drawing is on screen in full. The fallback
     keeps the old 42/58 split for the first frame, before any measurement. */
  .undrawn-ui { grid-template-columns: minmax(0, 1fr); grid-template-rows: var(--world-h, minmax(180px, 42fr)) minmax(0, 1fr); }
  .undrawn-ui #world-area { grid-column: 1; grid-row: 1; }
  /* The brand's tagline is the first thing the menu says; on a phone it costs
     40px of the editor's height, which is the height a 7x7 sheet needs. */
  .undrawn-ui .brand-tag { display: none; }
  .undrawn-ui #sidebar {
    grid-column: 1; grid-row: 2; border-left: 0; border-top: 1px solid #D8B17B80;
    border-radius: 16px 16px 0 0; padding: 10px 12px 0;
    box-shadow: 0 -12px 32px #16293B24, inset 0 1px 0 #FFFFFFd9;
  }
  .undrawn-ui #level-title, .undrawn-ui .view-name { display: none; }
  .undrawn-ui .dock { padding-bottom: calc(14px + env(safe-area-inset-bottom, 0px)); }
  .undrawn-ui .compass { transform: scale(.78); transform-origin: top right; }
  /* Phone chrome diet: the brand block is decoration (the menu carries it) and
     the two status rows stack for no reason at this width. Both heights go to
     the 3D strip, which is what the player actually reads. */
  .undrawn-ui .brand { display: none; }
  .undrawn-ui .dock .status { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; }
  .undrawn-ui .dock .status-row { border-bottom: 0; padding: 0; }
  /* The world can take the whole screen while the drawings step aside. The
     toggle sits bottom-left, above the pick note, where a thumb already is. */
  .undrawn-ui .world-expand { display: inline-flex; align-items: center; position: absolute; left: 14px; bottom: 46px; z-index: 6; min-height: 34px; padding: 0 12px; border: 1px solid #34435444; border-radius: 17px; background: #F7F4EEe6; color: var(--u-ink); font-size: calc(12px * var(--u-font-scale, 1)); cursor: pointer; backdrop-filter: blur(6px); }
  .undrawn-ui[data-world="expanded"] .sidebar-scroll { display: none; }
  .undrawn-ui[data-world="expanded"] .dock { margin-top: auto; }
}

/* ---- Layered workbench / dashboard pass ----
   The play screen is a desk, not a flattened form: the current level, the three
   drawings and the action dock each sit on their own raised paper surface. The
   menu becomes a small dashboard with a dark hero and independent cards. */
.undrawn-ui #sidebar {
  background:
    radial-gradient(circle at 18% 0%, #FFFFFFd9 0, #FFFFFF00 34%),
    linear-gradient(155deg, #FBF8F2 0%, #F3EDE2 58%, #ECE4D7 100%);
}
.undrawn-ui .prelude {
  position: relative; margin: 0 0 14px; padding: 14px;
  border: 1px solid #34435426; border-radius: 14px;
  background: linear-gradient(145deg, #FFFFFF 0%, #FBF8F1 62%, #F3EBDD 100%);
  box-shadow: 0 1px 0 #FFFFFF inset, 0 3px 0 #DED5C6, 0 14px 28px -18px #34435466;
}










.undrawn-ui #views { gap: 14px; margin-bottom: 14px; }
.undrawn-ui .view-panel {
  padding: 8px 8px 10px; border: 1px solid #3443542b; border-top: 3px solid var(--accent, var(--u-gold));
  border-radius: 11px; background: linear-gradient(150deg, #FFFFFF 0%, #FCFAF5 70%, #F3EDE2 100%);
  box-shadow: 0 1px 0 #FFFFFF inset, 0 3px 0 #DED5C6, 0 16px 26px -20px #34435480;
}
.undrawn-ui .view-head { padding: 0 2px; margin-bottom: 7px; }
.undrawn-ui .pixel-grid {
  padding: 6px; border: 1px solid #34435424; border-radius: 7px;
  background: linear-gradient(145deg, #F4F0E8, #E9E2D6);
  box-shadow: inset 0 1px 4px #34435418, 0 1px 0 #FFFFFF;
}
.undrawn-ui .rail-note .rule {
  border: 1px solid #34435424; border-left: 3px solid var(--u-gold); border-radius: 12px;
  background: linear-gradient(145deg, #FFFFFF 0%, #FCFAF5 70%, #F6F0E5 100%);
  box-shadow: 0 1px 0 #FFFFFF inset, 0 3px 0 #DED5C6, 0 18px 30px -22px #34435480;
}
.undrawn-ui .dock {
  margin: 0 -4px 10px; padding: 10px; border: 1px solid #3443542b; border-radius: 14px;
  background: linear-gradient(160deg, #FFFFFF 0%, #F8F4EC 62%, #EEE6D9 100%);
  box-shadow: 0 1px 0 #FFFFFF inset, 0 3px 0 #D8CFC0, 0 16px 30px -20px #34435488;
}
.undrawn-ui .dock .status {
  display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 2px;
}
.undrawn-ui .dock .status-row {
  padding: 7px 9px; border: 1px solid #3443541f; border-radius: 9px;
  background: #FFFFFF9c; box-shadow: inset 0 1px 0 #FFFFFF;
}
.undrawn-ui .draft-tools {
  border-radius: 9px; background: linear-gradient(180deg, #FFF9EC, #F4E6CC);
  box-shadow: inset 0 1px 0 #FFFFFF, 0 2px 0 #D8C39E;
}

.undrawn-ui .menu-card::before, .undrawn-ui .menu-card::after { display: none; }
.undrawn-ui .menu, .undrawn-ui .ending-screen {
  padding: 24px; background: #F3F0E9ed;
  background-image: radial-gradient(ellipse 60% 65% at 44% 36%, #FFFFFFe8, #FFFFFF00);
}
.undrawn-ui .menu-card, .undrawn-ui .ending-card {
  width: min(920px, 100%); max-height: 100%; box-sizing: border-box;
  padding: 24px; border: 1px solid #34435424; border-radius: 18px;
  background: #FCFBF8; box-shadow: 0 18px 60px #16293B26;
  animation: none; opacity: 1; overflow: auto; scrollbar-width: thin;
  mask-image: none; -webkit-mask-image: none;
}
.undrawn-ui .menu { background: #16293B80; }
.undrawn-ui .menu-card {
  --menu-inset: 24px; position: relative; width: min(456px, 100%); border-radius: 14px;
  padding: var(--menu-inset); scroll-padding-block: 68px 12px;
}
.undrawn-ui .menu-card[data-page="campaign"] { width: min(560px, 100%); }
.undrawn-ui .menu-card [hidden] { display: none; }
.undrawn-ui .menu-card:not([data-page="home"]) #menu-brand { display: none; }
.undrawn-ui .menu-hero {
  display: flex; align-items: center; min-height: 44px; justify-content: space-between;
  position: sticky; z-index: 2; top: calc(-1 * var(--menu-inset));
  margin: calc(8px - var(--menu-inset)) -6px 6px; padding-block: 8px; background: #FCFBF8;
}
.undrawn-ui .menu-brand { font-size: calc(24px * var(--u-font-scale, 1)); color: var(--u-deep); }
.undrawn-ui .menu-brand span { font-size: calc(13px * var(--u-font-scale, 1)); color: var(--u-brown); }
.undrawn-ui :is(.menu-back, .menu-close, .menu-reset) {
  border: 0; border-radius: 5px; background: transparent; color: var(--u-muted);
  font: inherit; font-size: calc(12px * var(--u-font-scale, 1)); cursor: pointer;
}
.undrawn-ui :is(.menu-back, .menu-close, .menu-reset):hover:not(:disabled) { background: #EFEAE1; }
.undrawn-ui .menu-back { display: inline-flex; align-items: center; gap: 9px; min-height: 44px; padding: 5px 7px; }
.undrawn-ui .menu-back::before, .undrawn-ui .menu-entries button::after {
  content: ''; display: block; width: 7px; height: 7px; border: solid currentColor; border-width: 1.5px 1.5px 0 0;
}
.undrawn-ui .menu-back::before { transform: rotate(-135deg); }
.undrawn-ui .menu-close { position: relative; flex: none; width: 44px; height: 44px; padding: 0; }
.undrawn-ui .menu-close:disabled { visibility: hidden; }
.undrawn-ui .menu-close::before, .undrawn-ui .menu-close::after {
  content: ''; position: absolute; top: 50%; left: 50%; width: 14px; height: 1.5px; border-radius: 1px;
  background: currentColor; transform: translate(-50%, -50%) rotate(45deg);
}
.undrawn-ui .menu-close::after { transform: translate(-50%, -50%) rotate(-45deg); }
.undrawn-ui .menu-intro { margin: 0 0 13px; color: var(--u-muted); font-size: calc(12px * var(--u-font-scale, 1)); line-height: 1.5; }
.undrawn-ui .menu-actions-hero { margin: 0 0 16px; }
.undrawn-ui .menu-actions-hero .menu-primary {
  min-height: 52px; padding: 9px 12px; border: 1px solid var(--u-deep); border-radius: 7px;
  background: var(--u-deep); color: #FFFDF6; box-shadow: none; font-size: calc(14px * var(--u-font-scale, 1));
}
.undrawn-ui .menu-actions-hero .menu-primary:hover:not(:disabled) { background: #3C5367; color: #FFFDF6; }
.undrawn-ui #menu-continue-label { display: block; margin-top: 2px; font-size: .83em; line-height: 1.35; font-weight: 400; }
.undrawn-ui .menu-entries { border-top: 1px solid #34435424; }
.undrawn-ui .menu-entries button {
  display: grid; grid-template-columns: auto 1fr 9px; gap: 8px; align-items: center; text-align: left;
  width: 100%; min-height: 46px; padding: 8px 10px; border: 0; border-bottom: 1px solid #3443541f;
  background: transparent; color: var(--u-ink); font: inherit; font-size: calc(13px * var(--u-font-scale, 1)); cursor: pointer;
}
.undrawn-ui .menu-entries button:last-child { border-bottom: 0; }
.undrawn-ui .menu-entries button:hover { background: #F4EFE6; }
.undrawn-ui .menu-entries button::after { grid-column: 3; transform: rotate(45deg); color: var(--u-muted); }
.undrawn-ui #save-warning { color: #A03628; }
.undrawn-ui .menu-entries small { text-align: right; color: var(--u-muted); font-size: calc(11px * var(--u-font-scale, 1)); }
.undrawn-ui .menu-section-title { margin: 0 0 10px; color: var(--u-deep); font-size: calc(20px * var(--u-font-scale, 1)); line-height: 1.3; }
.undrawn-ui .menu-stats { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 0 0 14px; }
.undrawn-ui .menu-stats .stat-cell { padding: 0; background: none; border: 0; line-height: 1.45; }
.undrawn-ui .menu-level-list { display: grid; gap: 10px; max-height: none; overflow: visible; }
.undrawn-ui .menu-level {
  position: relative; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 2px;
  min-height: 48px; padding: 4px 2px; border: 1px solid #34435430; border-radius: 6px;
  background: #FFFFFF; box-shadow: none; overflow: hidden;
}
.undrawn-ui .menu-level b { font-size: calc(12px * var(--u-font-scale, 1)); font-weight: 600; color: var(--u-ink); }
.undrawn-ui .menu-level span { font-size: calc(12px * var(--u-font-scale, 1)); color: var(--u-muted); }
.undrawn-ui .menu-level.cleared { background: #E9F0E6; }
.undrawn-ui .menu-level.cleared::after {
  content: '✓'; position: absolute; top: 3px; right: 5px; color: #426044; font-size: 12px;
}
.undrawn-ui .menu-level.flawless::after { content: '★'; color: var(--u-amber-ink); }
.undrawn-ui .menu-level.flawless { border-color: #D8B17B99; }
.undrawn-ui .menu-level.unfinished { border-color: #487570; }
.undrawn-ui .menu-level.unfinished::after {
  content: '续'; position: absolute; top: 3px; right: 5px; font-size: 11px; color: #21625C; font-weight: 600;
}
.undrawn-ui .menu-level:hover { background: #F1E9DA; }
.undrawn-ui .menu-journey .journey-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 14px; }
.undrawn-ui .menu-journey .journey-actions button {
  width: auto; min-height: 40px; padding: 6px 10px; border-radius: 6px; box-shadow: none;
}
.undrawn-ui #menu-restart { background: transparent; border-color: transparent; color: var(--u-muted); }
.undrawn-ui #menu-restart:hover { background: #F1E9DA; }
.undrawn-ui .menu-daily { margin: 0; border: 0; padding: 0; background: none; }
.undrawn-ui .menu-daily-status { margin: 5px 0 0; }
.undrawn-ui .menu-daily-go { width: 100%; min-height: 44px; margin: 12px 0 16px; border-radius: 7px; }
.undrawn-ui .menu-week { gap: 4px; }
.undrawn-ui .menu-week-summary { margin-top: 6px; }
.undrawn-ui .menu-practice { flex-wrap: wrap; gap: 6px; margin-top: 14px; }
.undrawn-ui .menu-practice button { min-width: 44px; min-height: 40px; padding: 4px 8px; border-radius: 6px; }
.undrawn-ui .menu-archive { margin-top: 14px; border-top: 1px solid #34435424; }
.undrawn-ui .menu-archive summary {
  min-height: 44px; box-sizing: border-box; padding: 11px 2px;
  color: var(--u-muted); font-size: calc(12px * var(--u-font-scale, 1)); line-height: 1.5;
}
.undrawn-ui .menu-archive summary span { float: right; color: var(--u-muted); font-size: calc(11px * var(--u-font-scale, 1)); }
.undrawn-ui .menu-archive-list { margin-top: 0; }
@media (max-width: 396px) {
  .undrawn-ui .menu-archive-list { grid-template-columns: repeat(auto-fit, minmax(48px, 1fr)); }
}
.undrawn-ui .menu-archive-list button { min-width: 0; min-height: 44px; padding: 5px 1px; border-radius: 5px; }
.undrawn-ui #pending-list { grid-template-columns: minmax(0, 1fr); }
.undrawn-ui #pending-list button {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
  gap: 4px 12px; padding: 6px 11px; color: var(--u-ink); font-size: calc(12px * var(--u-font-scale, 1));
}
.undrawn-ui #pending-list span { color: #316860; font-size: .95em; }
.undrawn-ui .menu-settings { display: grid; gap: 0; margin: 0; padding: 0; border: 0; }
.undrawn-ui .menu-settings label {
  display: flex; flex-direction: row-reverse; justify-content: space-between; gap: 10px; align-items: center;
  min-height: 47px; padding: 8px 0; border-bottom: 1px solid #34435424; font-size: calc(13px * var(--u-font-scale, 1));
}
.undrawn-ui .menu-settings label span { display: grid; gap: 3px; font-weight: 600; color: var(--u-ink); }
.undrawn-ui .menu-settings label small { font-size: calc(11px * var(--u-font-scale, 1)); font-weight: 400; color: var(--u-muted); }
.undrawn-ui .menu-settings input { width: 17px; height: 17px; accent-color: var(--u-deep); }
.undrawn-ui .save-tools { margin-top: 18px; color: var(--u-ink); font-size: calc(14px * var(--u-font-scale, 1)); }
.undrawn-ui .save-tools p { margin: 5px 0 0; font-size: .92em; line-height: 1.5; color: var(--u-muted); }
.undrawn-ui .save-tools [data-state="failed"] { color: #8b3024; }
.undrawn-ui .save-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
.undrawn-ui .save-actions button { flex: 1 1 7em; min-height: 44px; }
.undrawn-ui .save-tools + .menu-reset { margin-top: 18px; }
.undrawn-ui .progress-actions #progress-confirm[data-kind="merge"] { background: var(--u-deep); border-color: var(--u-deep); color: #fff; }
.undrawn-ui .menu-reset { display: block; min-height: 44px; margin: 12px 0 0 auto; padding: 6px 9px; }
@media (max-width: 560px) {
  .undrawn-ui .menu { padding: 10px; }
  .undrawn-ui .menu-card { --menu-inset: 16px; }
  .undrawn-ui .menu-brand { font-size: calc(19px * var(--u-font-scale, 1)); letter-spacing: .16em; }
  .undrawn-ui .week-day i { line-height: 1.2; white-space: normal; overflow-wrap: anywhere; }
}
.undrawn-ui .prelude { container: header / inline-size; flex: 0 0 auto; margin-bottom: 8px; padding: 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; }
.undrawn-ui .page-header { display: flex; flex-wrap: wrap; align-items: center; gap: 7px 12px; }
.undrawn-ui .current-page { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; flex: 1 1 auto; min-width: 0; }
.undrawn-ui .current-page #level-title { display: block; margin: 0; font-size: calc(19px * var(--u-font-scale, 1)); color: var(--u-deep); line-height: 1.25; }
.undrawn-ui .current-page #level-theme { font-size: calc(11px * var(--u-font-scale, 1)); color: var(--u-muted); }
.undrawn-ui .current-page #level-theme:empty { display: none; }
.undrawn-ui .page-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-left: auto; }
.undrawn-ui .level-prev-next { display: flex; flex: none; gap: 4px; }
.undrawn-ui .page-actions button { min-height: 30px; padding: 3px 7px; border: 1px solid #34435430; border-radius: 5px; background: #FFFFFF80; color: var(--u-muted); font-size: calc(11px * var(--u-font-scale, 1)); white-space: nowrap; cursor: pointer; }
.undrawn-ui .page-actions button:hover:not(:disabled) { background: #FFFFFF; color: var(--u-ink); }
.undrawn-ui .level-prev-next button { min-width: 26px; padding: 0 4px; font-size: calc(20px * var(--u-font-scale, 1)); line-height: 1; }
.undrawn-ui .level-prev-next button:disabled { opacity: .35; cursor: default; }
.undrawn-ui :is(#daily-open, .level-prev-next, #menu-continue)[hidden] { display: none; }
.undrawn-ui #menu-level-list { grid-template-columns: minmax(0, 1fr); gap: 9px; }
.undrawn-ui .chapter-label { display: block; margin-bottom: 4px; color: var(--u-muted); font-size: calc(11px * var(--u-font-scale, 1)); }
.undrawn-ui .chapter-tabs { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 5px; }
@media (max-width: 450px) {
  .undrawn-ui .chapter-tabs { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
@media (max-width: 350px) {
  .undrawn-ui .chapter-tabs { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
.undrawn-ui .menu-level[aria-current="step"] { border-color: var(--u-ink); background: #E6ECF1; }
.undrawn-ui #sidebar { padding-top: 14px; padding-bottom: 0; background-color: #F7F4EE; background-image: linear-gradient(180deg, #FFFFFF8c, #FFFFFF00 140px); box-shadow: inset 1px 0 #D8B17B66; }

.undrawn-ui .sidebar-scroll { scrollbar-width: thin; scrollbar-color: #34435426 transparent; }
.undrawn-ui #views { margin-top: 10px; }
.undrawn-ui .view-panel { border-radius: 8px; background: #FFFFFF70; box-shadow: 0 2px 8px #3443540a; }
.undrawn-ui .rule, .undrawn-ui .rule-chip { border-radius: 8px; box-shadow: 0 2px 8px #3443540a; }
.undrawn-ui .rail-note[data-density="full"] .rule { padding-top: 14px; padding-bottom: 14px; }
.undrawn-ui .dock { border-radius: 10px 10px 0 0; padding: 9px 10px 10px; border: 1px solid #3443541a; border-bottom: 0; box-shadow: 0 -4px 18px #3443540a; }
@container header (max-width: 500px) {
  .undrawn-ui #daily-open { display: none; }
}
@container header (max-width: 519px) {
  .undrawn-ui .current-page #level-theme { display: none; }
}
@container header (max-width: 409px) {
  .undrawn-ui .level-prev-next { display: none; }
  .undrawn-ui .page-header { gap: 5px 6px; }
  .undrawn-ui .page-actions { gap: 4px; }
  .undrawn-ui .page-actions button { padding-inline: 6px; }
}
@media (min-width: 561px) and (max-width: 900px), (min-width: 561px) and (max-height: 520px) {
  .undrawn-ui .compass { width: 78px; top: 12px; right: 12px; padding: 4px; transform: none; }
  .undrawn-ui .compass-head, .undrawn-ui .compass-dot { display: none; }
  .undrawn-ui .compass-foot { justify-content: center; padding-inline: 0; font-size: 10px; }
  .undrawn-ui .world-info { bottom: 10px; max-width: calc(100% - 28px); }
  .undrawn-ui .guide, .undrawn-ui .feedback[data-stuck="true"], .undrawn-ui .feedback[data-conflict="true"] {
    left: 12px; top: 12px; width: min(230px, calc(100% - 116px)); padding: 8px 10px;
  }
}
@media (min-width: 561px) and (max-height: 460px) {
  .undrawn-ui .guide, .undrawn-ui .world-info:not(:has(.active)) { display: none; }
}
@media (min-width: 561px) and (max-width: 740px) {
  .undrawn-ui .status-row { padding-inline: 4px; }
  .undrawn-ui .reach-note { display: none; }
}
.undrawn-ui .ending-card { width: min(600px, 100%); padding: 32px; }
.undrawn-ui .pause-card { border-radius: 12px; box-shadow: 0 10px 36px #16293B20; }
.undrawn-ui #menu-reset { color: #842D32; }
.undrawn-ui .progress-dialog {
  box-sizing: border-box; width: min(410px, calc(100% - 24px)); max-height: calc(100% - 24px);
  padding: 20px; overflow: auto; border: 1px solid #34435433; border-radius: 12px;
  background: var(--u-paper); color: var(--u-ink); pointer-events: auto;
}
.undrawn-ui .progress-dialog::backdrop { background: #16293B80; }
.undrawn-ui .progress-dialog h2 { margin: 0 0 8px; font-size: calc(19px * var(--u-font-scale, 1)); }
.undrawn-ui .progress-dialog p { margin: 0; font-size: calc(14px * var(--u-font-scale, 1)); line-height: var(--u-lead-body); color: var(--u-muted); }
.undrawn-ui .progress-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 18px; }
.undrawn-ui .progress-actions button {
  min-height: 44px; padding: 6px 14px; border: 1px solid #34435444; border-radius: 6px;
  background: var(--u-white); color: var(--u-ink); font: inherit; font-size: calc(13px * var(--u-font-scale, 1)); cursor: pointer;
}
.undrawn-ui .progress-actions button:hover { border-color: var(--u-ink); }
.undrawn-ui .progress-actions #progress-confirm { background: #842D32; color: #FFFDF6; border-color: #842D32; }
.undrawn-ui .progress-actions #progress-confirm:hover { background: #702329; }
/* A mini result still needs its forward action. Replace the duplicated summary
   with the action instead of hiding the whole footer and its button. */
.undrawn-ui .rail-note[data-mode="mini"]:has(.clear-hook:not([hidden])) .clear-mini { display: none; }
.undrawn-ui .rail-note[data-mode="mini"]:has(.clear-hook:not([hidden])) .clear-foot,
.undrawn-ui .rail-note[data-mode="mini"]:has(.clear-share:not([hidden])) .clear-foot { display: block; padding: 0; border: 0; }
.undrawn-ui .rail-note[data-mode="mini"]:has(.clear-share:not([hidden])) .clear-card {
  flex-direction: row-reverse; align-items: center; justify-content: space-between; gap: 4px;
}
.undrawn-ui .rail-note[data-mode="mini"] .clear-share { margin: 0; min-height: 32px; padding-inline: 10px; white-space: nowrap; }
.undrawn-ui .rail-note[data-mode="mini"] .clear-foot { flex: none; }
.undrawn-ui .rail-note[data-mode="mini"] { min-height: 46px; }
.undrawn-ui .rail-note[data-mode="mini"] .clear-foot :is(#clear-goal, #clear-next) { display: none; }
.undrawn-ui .rail-note[data-mode="mini"] .clear-hook:not([hidden]) { display: block; width: 100%; margin: 0; padding: 4px 7px; white-space: normal; background: #F3E7D3; border: 1px solid #D8B17B; color: #76501C; }
.undrawn-ui #world-mobile-status { display: none; }
.undrawn-ui[data-mobile-focus="true"] .mobile-view-tabs button[data-hint]::after {
  content: ''; display: inline-block; width: 6px; height: 6px; margin-left: 5px;
  border-radius: 50%; background: var(--u-amber); vertical-align: middle;
}
.undrawn-ui[data-mobile-focus="true"] .mobile-view-tabs { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; margin: 0 0 8px; }
.undrawn-ui[data-mobile-focus="true"] .mobile-view-tabs button { min-height: 44px; border: 1px solid #34435433; border-radius: 4px; background: #FFFFFFb8; color: var(--u-muted); font-size: calc(12px * var(--u-font-scale, 1)); cursor: pointer; }
.undrawn-ui[data-mobile-focus="true"] .mobile-view-tabs button.active { border-color: var(--u-amber); background: #D8B17B26; color: var(--u-brown); font-weight: 700; }
.undrawn-ui[data-mobile-focus="true"] #views { grid-template-columns: minmax(0, 1fr) !important; justify-content: stretch !important; overflow-x: auto; }
.undrawn-ui[data-mobile-focus="true"] .view-panel { grid-row: 1 !important; width: max-content; margin: 0 auto; }
.undrawn-ui[data-mobile-focus="true"] .pixel-grid { gap: 2px; }
.undrawn-ui[data-mobile-focus="true"] .view-head { display: none; }
.undrawn-ui[data-mobile-focus="true"] .view-panel { padding: 4px 6px 6px; }
.undrawn-ui[data-mobile-focus="true"] .pixel-grid { padding: 4px; }
.undrawn-ui[data-mobile-focus="true"] .mobile-view-tabs { margin-bottom: 4px; flex: none; }
.undrawn-ui[data-mobile-focus="true"] #views { margin-top: 6px; margin-bottom: 2px; }
@media (min-width: 561px) and (max-width: 1100px) and (max-height: 560px) {
  .undrawn-ui #sidebar { padding: 6px 10px 0; }
  .undrawn-ui .prelude { margin-bottom: 4px; }
  .undrawn-ui .page-header { margin-bottom: 0; }
  .undrawn-ui .mobile-view-tabs button { min-height: 36px; }
  .undrawn-ui .dock { margin: 0; padding: 4px; }
  .undrawn-ui .dock .status-row { padding: 2px 4px; border: 0; background: none; box-shadow: none; }
  .undrawn-ui .draft-tools { padding-block: 2px; margin-bottom: 3px; }
  .undrawn-ui .rail-note[data-mode="rule"] { display: none; }
  .undrawn-ui .reach-note { display: none; }
}
@media (max-width: 560px) {
  .undrawn-ui #sidebar { padding: 6px 10px 0; }
  .undrawn-ui .level-prev-next { display: none; }
  .undrawn-ui .prelude { margin-bottom: 6px; }
  .undrawn-ui .page-header { margin-bottom: 6px; }
  .undrawn-ui .dock .status { display: none; }
  .undrawn-ui #world-mobile-status { display: flex; align-items: center; position: absolute; right: 12px; bottom: 14px; z-index: 5; box-sizing: border-box; min-height: 32px; padding: 3px 7px; border: 1px solid #F7F4EE44; border-radius: 5px; background: #16293Be6; color: #FFFDF6; font-size: calc(11px * var(--u-font-scale, 1)); pointer-events: none; }
  .undrawn-ui .world-expand { bottom: 8px; min-height: 44px; }
  .undrawn-ui .pick-note:not([hidden]) ~ .world-expand { bottom: 38px; }
  .undrawn-ui .pick-note:not([hidden]) ~ #world-mobile-status { display: none; }
  .undrawn-ui .pick-note { bottom: 6px; left: 8px; right: 8px; font-variant-numeric: tabular-nums; }
  .undrawn-ui .compass { right: 12px; top: max(8px, env(safe-area-inset-top, 0px)); width: 72px; padding: 3px 4px 5px; transform: none; }
  .undrawn-ui .compass-head { display: none; }
  .undrawn-ui .compass-foot { justify-content: center; padding-inline: 0; font-size: calc(10px * var(--u-font-scale, 1)); }
  .undrawn-ui .compass-dot { display: none; }
  .undrawn-ui .anim-status { left: 12px; right: auto; top: max(8px, env(safe-area-inset-top, 0px)); max-width: calc(100% - 106px); }
  .undrawn-ui .current-page #level-title { font-size: calc(16px * var(--u-font-scale, 1)); }
  .undrawn-ui .rule-chip { display: none !important; }
  .undrawn-ui .toast { bottom: 62px; }
  /* The copy button already confirms the result. Keep its longer status
     accessible without covering the controls or the closing line. */
  .undrawn-ui:has(#clear-share:not([hidden])) #message {
    width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; padding: 0;
  }
  .undrawn-ui .ending.show {
    top: max(8px, env(safe-area-inset-top, 0px)); bottom: auto; left: 10px;
    width: min(280px, calc(100% - 104px)); padding: 6px 8px;
    max-height: calc(100% - 98px - env(safe-area-inset-top, 0px));
    overflow-y: auto; touch-action: pan-y; overscroll-behavior: contain;
  }
  .undrawn-ui .rail-note[data-mode="rule"][data-density="micro"] { background: none; border: 0; }
  .undrawn-ui .page-actions button { min-height: 34px; }
  .undrawn-ui .dock { margin: 0; padding: 5px 6px calc(14px + env(safe-area-inset-bottom, 0px)); }
}
.undrawn-ui:not([data-world="expanded"]) #message[data-level-announcement="true"] {
  width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; padding: 0; visibility: visible;
}
/* A rendering freeze must never leave a white/blurred animation on the UI.
   The world and page number already communicate the turn; no veil is needed. */
.undrawn-ui .transition { display: none !important; }

/* The camera measures the visible strip, including when a complex sheet
   borrows width. Constrain the paper on wide monitors, not the world. */
@media (min-width: 901px) {
  .undrawn-ui { grid-template-columns: minmax(0,1fr) clamp(438px,37vw,610px); }
  .undrawn-ui[data-board="wide"] { grid-template-columns: minmax(0,1fr) clamp(470px,40vw,680px); }
}
.undrawn-ui .objective {
  display: flex; align-items: center; gap: 6px; min-height: 28px;
  margin-top: 8px; padding-bottom: 11px; border-bottom: 1px solid #253D531A;
}
.undrawn-ui #rule-goal { margin-right: auto; color: #41576A; font-size: calc(14px * var(--u-font-scale,1)); }
.undrawn-ui #rule-goal::before { content: '✦'; color: #A86B1E; margin-right: 7px; }
.undrawn-ui .page-actions :is(button,#rule-toggle,#menu-open) {
  border: 0; background: transparent; font-size: calc(13px * var(--u-font-scale,1)); border-radius: 6px;
}
.undrawn-ui .page-actions button:hover:not(:disabled) { background-color: #16293B0C; color: var(--u-deep); }
.undrawn-ui .page-actions .level-prev-next { border-right: 1px solid #34435422; padding-right: 5px; }
.undrawn-ui .page-actions .level-prev-next button { font-size: 19px; }
.undrawn-ui .objective :is(#practice-next,#daily-open):not([hidden]) {
  border: 0; background: transparent; display: inline-flex; align-items: center;
  font-size: calc(12px * var(--u-font-scale,1)); min-height: 28px; padding: 0 6px;
  color: var(--u-amber-ink); cursor: pointer;
}
.undrawn-ui #practice-next[hidden] { display: none; }
.undrawn-ui .rail-note[data-mode="rule"] { display: none; }
.undrawn-ui .view-name { font-size: calc(14px * var(--u-font-scale,1)); }
.undrawn-ui .view-panel { box-shadow: 0 2px 6px #3B2B1607; }
.undrawn-ui #views { justify-content: safe center; }
.undrawn-ui:not([data-mobile-focus="true"]) #views:has(+ [data-mode="rule"]) { margin-block: auto; }
.undrawn-ui .dock { border: none; box-shadow: none; background: none; margin-inline: 0; padding-inline: 0; }
.undrawn-ui .dock .status-row { background: none; border: 0; box-shadow: none; padding: 4px 2px; }
.undrawn-ui #read-note {
  color: var(--u-brown); background: none; border: none; font: inherit;
  flex: none; min-width: 44px; min-height: 44px; cursor: pointer;
}
.undrawn-ui #full-note {
  white-space: pre-line; line-height: 1.7; font-size: calc(14px * var(--u-font-scale,1));
  color: var(--u-ink); padding: 14px; overflow-y: auto; overscroll-behavior: contain;
}
.undrawn-ui :is(#board-tools,#full-note) {
  box-sizing: border-box; position: fixed; inset: auto; margin: 0; width: 164px;
  border: 1px solid #34435424; border-radius: 11px; background: #FFFDF9;
  box-shadow: 0 10px 36px #16293B29, 0 2px 4px #16293B0A;
}
.undrawn-ui #board-tools { padding: 5px; }
.undrawn-ui #board-tools button {
  width: 100%; border: none; background: transparent; color: var(--u-ink); text-align: left;
  font-size: calc(14px * var(--u-font-scale,1)); padding: 8px 14px; min-height: 44px; cursor: pointer; border-radius: 6px;
}
.undrawn-ui #board-tools button:hover { background: #EDE9E1; }
.undrawn-ui #board-tools #reset { color: #973E33; }
.undrawn-ui #action-note {
  display: flex; align-items: center; gap: 10px; box-sizing: border-box; min-width: 0;
  height: calc(68px * var(--u-font-scale,1)); margin: 0 0 10px; padding: 7px 12px;
  border-radius: 8px; background: #ECE9E0; color: #374E61;
  font-size: calc(13px * var(--u-font-scale,1)); line-height: 1.55;
}
.undrawn-ui #action-note:has([data-conflict="true"]) { background: #F5E4E0; }
.undrawn-ui #action-note:has(.action-guide[hidden]):has(.action-feedback[hidden]):has(#draft-tools[hidden]) { visibility: hidden; }
.undrawn-ui #action-note:has(#draft-tools[hidden]):has(#guide[hidden]):has(#feedback[hidden]):has(~ .controls #next:not([hidden])) { display: none; }
.undrawn-ui[data-coach="open"] #action-note:has(#draft-tools[hidden]):has(#feedback[hidden]) { visibility: hidden; }
.undrawn-ui #action-note #draft-tools { flex: none; font-weight: 600; font-size: .93em; color: var(--u-brown); }
.undrawn-ui #action-note :is(#feedback,#guide) {
  position: static; box-sizing: border-box; width: auto; flex: 1; max-height: 100%;
  overflow-y: auto; scrollbar-width: thin; touch-action: pan-y; overscroll-behavior: contain;
  font: inherit; margin: 0; padding: 0; text-wrap: pretty;
}
.undrawn-ui #action-note :is(.hint,.conflict) { color: inherit; font: inherit; margin: 0; }
.undrawn-ui #action-note .conflict.active { padding: 0; border: 0; background: none; color: #922A37; font-weight: 600; }
.undrawn-ui #action-note .stuck-card { margin: 0; border: 0; padding: 0; }
.undrawn-ui #action-note .stuck-card:not(:empty) { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit,minmax(170px,1fr)); }
.undrawn-ui #action-note .stuck-row { margin: 0; padding: 0; border: 0; }
.undrawn-ui #action-note .stuck-head { font-size: 1em; line-height: 1.35; }
.undrawn-ui #action-note .stuck-detail { font-size: .95em; line-height: 1.35; }
.undrawn-ui .mobile-view-tabs button { position: relative; align-items: center; justify-content: center; gap: 6px; }
.undrawn-ui .mobile-view-tabs svg { width: 26px; height: 26px; flex-shrink: 0; pointer-events: none; }
.undrawn-ui .mobile-view-tabs button[data-conflict] { border-color: #A52C42; }
.undrawn-ui[data-mobile-focus="true"] .mobile-view-tabs button[data-hint]::after {
  position: absolute; right: 3px; top: 3px; margin: 0;
}
.undrawn-ui[data-mobile-focus="true"] .mobile-view-tabs button { display: flex; padding: 2px; }
@media (max-width: 560px), (max-width: 1100px) and (max-height: 560px) {
  .undrawn-ui .objective { display: none; }
}
.undrawn-ui #sheet-mode:not([hidden]) {
  flex: none; min-height: 34px; padding: 4px 9px; font-size: calc(13px * var(--u-font-scale,1));
  border: 1px solid #47647C55; border-radius: 6px; background: #FFFDF8; color: #294966;
}
.undrawn-ui #sheet-mode:hover { background: #E4EFF6; }
.undrawn-ui .objective:has(#sheet-mode:not([hidden])) { flex-wrap: wrap; }
@media (max-width: 1099px) {
  .undrawn-ui .objective:has(#sheet-mode:not([hidden])) #daily-open { display: none; }
}
@media (min-width: 561px) and (min-height: 561px) {
  .undrawn-ui[data-mobile-focus="true"] #views:has(+ [data-mode="rule"]) { margin-block: auto; }
}
.undrawn-ui[data-board="wide"][data-mobile-focus="false"] #views { gap: 9px; }
.undrawn-ui[data-board="wide"][data-mobile-focus="false"] .view-panel { padding: 5px; }
.undrawn-ui[data-board="wide"][data-mobile-focus="false"] .view-head { margin-bottom: 4px; }
.undrawn-ui[data-board="wide"][data-mobile-focus="false"] .pixel-grid { gap: 2px; padding: 4px; }
.undrawn-ui[data-mobile-focus="true"] #action-note {
  border-radius: 6px; height: calc(43px * var(--u-font-scale,1)); padding: 4px 7px;
  margin: 0 0 5px; font-size: calc(12px * var(--u-font-scale,1)); line-height: 1.42;
}
.undrawn-ui[data-mobile-focus="true"][data-coach="open"] #action-note:has(#draft-tools[hidden]):has(#feedback[hidden]) { display: none; }
.undrawn-ui[data-mobile-focus="true"] .page-actions :is(button,#rule-toggle,#menu-open) { font-size: calc(12px * var(--u-font-scale,1)); padding-inline: 5px; }
.undrawn-ui[data-mobile-focus="true"] .mobile-view-tabs button { font-size: calc(12px * var(--u-font-scale,1)); }
@media (max-width: 359px) {
  .undrawn-ui .mobile-view-tabs svg { width: 21px; height: 21px; }
  .undrawn-ui .mobile-view-tabs button { gap: 3px; }
}
@media (min-width: 561px) and (max-height: 560px) {
  .undrawn-ui[data-mobile-focus="true"] .dock .status { display: none; }
}

.undrawn-ui #views.tutorial { grid-template-columns: minmax(0, 372px); }
.undrawn-ui #views.tutorial .view-panel {
  display: grid; grid-template-columns: 28% max-content; align-items: center;
  border-top-width: 1px; border-top-color: #3443542b; border-left: 3px solid var(--accent);
}
.undrawn-ui #views.tutorial .view-head { flex-direction: column; margin: 0; gap: 5px; padding-left: 10px; }
.undrawn-ui #views.tutorial .view-name { font-size: calc(14px * var(--u-font-scale,1)); }
.undrawn-ui #views.tutorial .view-tone { display: none; }
.undrawn-ui .rail-note[data-mode="full"] #clear-card { max-height: 196px; justify-content: space-evenly; }
@media (min-width: 561px) and (max-height: 680px) {
  .undrawn-ui[data-mobile-focus="false"] #views { gap: 9px; }
  .undrawn-ui[data-mobile-focus="false"] .view-panel { padding: 5px; }
  .undrawn-ui[data-mobile-focus="false"] .view-head { margin-bottom: 4px; }
  .undrawn-ui[data-mobile-focus="false"] .pixel-grid { gap: 2px; padding: 4px; }
  .undrawn-ui #action-note { height: calc(52px * var(--u-font-scale,1)); margin-bottom: 6px; padding-block: 4px; }
  .undrawn-ui .objective { margin-top: 3px; padding-bottom: 5px; }
  .undrawn-ui .dock .status-row { padding-block: 2px; }
}
@media (max-width: 359px) and (max-height: 600px) {
  .undrawn-ui[data-mobile-focus="true"] .view-panel { padding-block: 0 3px; }
  .undrawn-ui[data-mobile-focus="true"] .pixel-grid { padding-block: 1px; }
  .undrawn-ui[data-mobile-focus="true"] .prelude { margin-bottom: 3px; }
}
@media (max-width: 560px) and (max-height: 700px) {
  .undrawn-ui:not([data-world="expanded"]) .compass { transform: scale(.72); transform-origin: top right; }
  .undrawn-ui[data-mobile-focus="true"] .view-panel { padding-block: 0 3px; }
  .undrawn-ui[data-mobile-focus="true"] .pixel-grid { padding-block: 1px; }
}
`;
