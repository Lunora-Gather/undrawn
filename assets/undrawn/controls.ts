/** Original, single-stroke marks for the drawing desk. Only static paths
 * enter the UI template. Button names and dynamic labels remain real text. */
const shapes = {
  check: 'M5 12l5 5 9-10',
  solved: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z M8 12l3 3 5-6',
  pen: 'M4 20l2-8 10-10 6 6-10 10-8 2Z M13 5l6 6 M6 12l6 6 M4 20h8',
  undo: 'M9 5l-6 6 6 6 M4 11h10a7 7 0 0 1 7 7v1',
  bulb: 'M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9H9Z M10 21h4 M12 17v-5l-2-2m2 2 2-2',
  dots: 'M5 12h.1 M12 12h.1 M19 12h.1',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  book: 'M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4Q16 3 12 6v15',
  menu: 'M3 6h18 M3 12h18 M3 18h18',
  erase: 'M8 20l-6-6L14 2l8 8-10 10H8Z M7 9l8 8 M12 20h10',
  center: 'M9 4H4v5 M15 4h5v5 M4 15v5h5 M20 15v5h-5 M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0',
  reset: 'M3 4v6h6 M3 10a9 9 0 1 1 1 7',
  warning: 'M12 2 1.5 21h21L12 2Z M12 9v5 M12 17h.01',
  play: 'M6 4l14 8-14 8Z',
  settings: 'M3 7h4m6 0h8 M7 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0 M3 17h8m6 0h4 M11 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  calendar: 'M3 6q0-1 1-1h16q1 0 1 1v14q0 1-1 1H4q-1 0-1-1V6Z M3 10h18 M8 3v4 M16 3v4 M9 15l2 2 4-4',
};

export function glyph(mark: keyof typeof shapes): string {
  return `<svg class="mark mark-${mark}" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="${mark === 'dots' ? 3.8 : 1.8}" stroke-linejoin="round" stroke-linecap="round"><path d="${shapes[mark]}"/></svg>`;
}

export const controlStyles = `
.undrawn-ui .mark { display: block; flex: none; pointer-events: none; }
.undrawn-ui :is(button,summary,.menu-settings label) {
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  -webkit-user-select: none; user-select: none;
}
.undrawn-ui button:not(.pixel), .undrawn-ui .menu-settings input {
  transition: background-color .14s ease, color .14s ease, border-color .14s ease, box-shadow .14s ease, filter .1s ease;
}
.undrawn-ui :is(button,summary,input):focus-visible {
  z-index: 3; outline: 2px solid #9D5811; outline-offset: 2px; box-shadow: 0 0 0 2px #FFFCF5;
}
.undrawn-ui :is(#board-tools,.mobile-view-tabs) button:focus-visible,
.undrawn-ui .page-actions button:focus-visible { outline-offset: -2px; }
.undrawn-ui .pixel.editable:focus-visible { z-index: 6; outline: 2px solid #163959; outline-offset: 0; }

/* Fixed tracks keep Undo and Hint under the pointer through state changes. */
.undrawn-ui .controls {
  container: actions / inline-size; display: grid; gap: 7px;
  grid-template-columns: minmax(0,1.95fr) minmax(0,1fr) minmax(0,1.16fr) 48px;
  margin: 0 0 8px;
}
.undrawn-ui .controls:has(#next:not([hidden])) { grid-template-columns: minmax(0,3.11fr) minmax(0,1fr) 48px; }
.undrawn-ui .controls button:not([hidden]) {
  display: flex; align-items: center; justify-content: center; gap: 6px;
  min-height: 46px; min-width: 0; box-sizing: border-box; padding: 6px 3px;
  font-size: calc(14px * var(--u-font-scale,1)); font-weight: 550; line-height: 1.25;
  font-variant-numeric: tabular-nums; white-space: nowrap; cursor: pointer;
  border: 1px solid #CDD1D1; border-radius: 9px; color: #2C4455; background: #FFFDF9;
  box-shadow: inset 0 1px 0 #FFFFFF, 0 2px 0 #364B5C12;
}
.undrawn-ui .controls button[hidden] { display: none; }
.undrawn-ui .controls #hint-btn:enabled {
  color: #805114; border-color: #DEC399; background-color: #FFF8E9;
}
.undrawn-ui .controls #hint-btn:enabled:not([data-tier="0"]) { background-color: #F9EBCF; border-color: #CB994D; }
.undrawn-ui .controls #more { border-color: #34435421; background: #34435406; box-shadow: none; }
.undrawn-ui .controls #more span, .undrawn-ui #commit:not(.blocked) .mark-warning,
.undrawn-ui #commit.blocked .mark-pen { display: none; }
.undrawn-ui .controls #more .mark { width: 22px; height: 22px; }
.undrawn-ui .controls #more[aria-expanded="true"] { color: #FFFDF9; background: #354C60; border-color: #354C60; }
.undrawn-ui .controls :is(#commit,#next):enabled,
.undrawn-ui .menu-actions-hero .menu-primary:not([hidden]), .undrawn-ui #menu-daily {
  color: #FFFDF8; background-color: #193347; border: 1px solid #112D42;
  background-image: linear-gradient(#FFFFFF0E, transparent 80%); font-weight: 650;
  border-radius: 9px; box-shadow: inset 0 1px 0 #FFFFFF22, 0 2px 0 #102638, 0 5px 10px -4px #142A4038;
}
.undrawn-ui .controls #commit:enabled .mark { color: #F8D59A; }
.undrawn-ui .controls #next:enabled { background-color: #915514; border-color: #84490F; box-shadow: 0 2px 0 #693B0F; }
.undrawn-ui .controls button:disabled {
  background: #EDEDE9; border-color: #DCDFDB; color: #737E85; box-shadow: none; cursor: default;
}
.undrawn-ui .controls #commit:disabled { color: #576876; background: #E2E7E8; border-color: #CDD6DA; }
.undrawn-ui .controls #commit.blocked:disabled { color: #912736; background: #FAECE8; border-color: #D89A98; cursor: not-allowed; }
.undrawn-ui .controls :is(#commit,#hint-btn)[aria-busy="true"]:disabled { cursor: progress; }
.undrawn-ui .controls button:focus-visible { outline-offset: 2px; }
@container actions (max-width: 378px) {
  .undrawn-ui .controls button:not([hidden]) { font-size: calc(13px * var(--u-font-scale,1)); gap: 4px; }
  .undrawn-ui .controls button .mark { width: 16px; height: 16px; }
  .undrawn-ui #hint-btn:not([data-tier="0"]) .mark { display: none; }
}
@container actions (max-width: 315px) {
  .undrawn-ui .controls button:not([hidden]) { font-size: calc(12px * var(--u-font-scale,1)); gap: 3px; }
  .undrawn-ui #undo .mark, .undrawn-ui #hint-btn .mark { display: none; }
}
@media (max-width: 560px), (max-height: 680px) {
  .undrawn-ui .controls { gap: 5px; margin-bottom: 0; }
  .undrawn-ui .controls button:not([hidden]) { min-height: 44px; }
}
@media (min-width: 561px) and (max-height: 460px) {
  .undrawn-ui .controls button:not([hidden]) { min-height: 38px; }
}

/* The chapter controls remain neutral so the drawing stays dominant. */
.undrawn-ui .page-actions { gap: 3px; }
.undrawn-ui .page-actions .level-prev-next button:first-child { border-radius: 7px 0 0 7px; }
.undrawn-ui .page-actions :is(button,#rule-toggle,#menu-open) {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  min-height: 36px; min-width: 44px; padding-inline: 7px; font-weight: 500;
}
.undrawn-ui .page-actions .mark, .undrawn-ui #daily-open .mark { width: 15px; height: 15px; }
.undrawn-ui .page-actions #menu-open { background-color: #253D530B; border: 1px solid #253D5314; }
.undrawn-ui .page-actions #rule-toggle.active { background: #E5EAED; color: #193347; }
.undrawn-ui .page-actions .level-prev-next {
  gap: 0; margin-right: 4px; padding: 0; border-radius: 8px; border: 1px solid #374D621F; background: #FFFDF8;
}
.undrawn-ui #sidebar .level-prev-next button { min-width: 34px; min-height: 34px; padding: 0; }
@media (pointer: coarse) {
  .undrawn-ui #sidebar .level-prev-next button { min-width: 44px; min-height: 42px; }
}
.undrawn-ui .page-actions .level-prev-next button + button { border-left: 1px solid #374D621F; border-radius: 0 7px 7px 0; }
.undrawn-ui .objective #daily-open::before { display: none; }
.undrawn-ui .objective :is(#practice-next,#daily-open):not([hidden]) { border-radius: 6px; min-height: 32px; }
@container header (max-width: 449px) {
  .undrawn-ui .page-actions .mark:not(.mark-left,.mark-right) { display: none; }
}
@media (max-width: 560px) {
  .undrawn-ui .page-actions :is(button,#rule-toggle,#menu-open) { min-height: 40px; }
}
@media (min-width: 561px) and (max-height: 460px) {
  .undrawn-ui .page-actions :is(button,#rule-toggle,#menu-open) { min-height: 32px; }
}

/* Menu items and destructive commands */
.undrawn-ui #board-tools { width: 182px; padding: 6px; }
.undrawn-ui #board-tools button:not([hidden]) { display: flex; align-items: center; gap: 12px; padding: 9px 12px; }
.undrawn-ui #board-tools #reset { border-top: 1px solid #A03D3426; margin-top: 4px; }
.undrawn-ui #board-tools kbd {
  font: 12px/1.5 system-ui; color: #725D55; border: 1px solid #E3DCD2;
  min-width: 19px; border-radius: 4px; margin-left: auto; text-align: center;
}
.undrawn-ui .menu-actions-hero .mark-play { display: inline-block; vertical-align: -3px; margin-right: 9px; fill: #F6D297; stroke: #F6D297; }
.undrawn-ui .menu-entries button {
  grid-template-columns: 20px auto minmax(0,1fr) 9px; min-height: 52px;
  column-gap: 10px; font-weight: 550; font-size: calc(14px * var(--u-font-scale,1));
}
.undrawn-ui .menu-entries button::after { grid-column: 4; }
.undrawn-ui .menu-entries .mark { color: #556B7B; }
.undrawn-ui .menu-entries small { font-size: calc(12px * var(--u-font-scale,1)); font-weight: 400; }
.undrawn-ui .menu-settings label { padding-inline: 6px; }
.undrawn-ui .menu-settings input {
  appearance: none; -webkit-appearance: none; margin: 0; flex: none; box-sizing: border-box;
  width: 42px; height: 24px; border-radius: 20px; padding: 3px; cursor: pointer; background-color: #87939B;
}
.undrawn-ui .menu-settings input::before {
  content: ''; display: block; width: 18px; height: 18px; border-radius: 50%;
  background: #FFFDF8; box-shadow: 0 1px 3px #13263855; transition: transform .14s ease;
}
.undrawn-ui .menu-settings input:checked { background-color: #22645D; }
.undrawn-ui .menu-settings input:checked::before { transform: translateX(18px); }
.undrawn-ui .menu-settings input:focus-visible { outline: 2px solid #9D5811; outline-offset: 3px; }
.undrawn-ui .menu-journey .journey-actions button, .undrawn-ui .menu-practice button { min-height: 44px; }
.undrawn-ui .mobile-view-tabs button { border-radius: 8px; }
.undrawn-ui .mobile-view-tabs button.active { box-shadow: inset 0 -2px 0 #B67421; }
.undrawn-ui #world-expand { border-radius: 10px; color: #20394E; background: #FFFDF5F2; box-shadow: 0 2px 6px #15294226; }
.undrawn-ui #world-expand[aria-pressed="true"] { background: #183347; color: #FFFDF8; border-color: #FFFDF880; }
@media (hover: hover) and (pointer: fine) {
  .undrawn-ui .controls :is(#commit,#next):enabled:hover,
  .undrawn-ui .menu-actions-hero .menu-primary:not([hidden]):hover, .undrawn-ui #menu-daily:hover { filter: brightness(1.14); }
  .undrawn-ui .controls #undo:enabled:hover, .undrawn-ui .controls #more[aria-expanded="false"]:hover,
  .undrawn-ui .page-actions #menu-open:hover, .undrawn-ui .menu-settings label:hover,
  .undrawn-ui .mobile-view-tabs button:not(.active):hover { background-color: #E7EBEC; border-color: #9DABB3; }
  .undrawn-ui .controls #hint-btn:enabled:hover, .undrawn-ui .objective #daily-open:hover { background-color: #F9EACB; border-color: #C89A51; }
  .undrawn-ui #board-tools #reset:hover { background: #FAE9E4; }
  .undrawn-ui .menu-level:hover { box-shadow: inset 0 0 0 1px #B6772D; }
}
.undrawn-ui button:not(.pixel):enabled:active, .undrawn-ui .menu-settings label:active {
  filter: brightness(.91); transition-duration: 0s;
}
.undrawn-ui .controls :is(#commit,#next,#undo,#hint-btn,#more):enabled:active,
.undrawn-ui .menu-actions-hero .menu-primary:enabled:active, .undrawn-ui #menu-daily:enabled:active {
  box-shadow: inset 0 2px 4px #1428313D; filter: brightness(.91);
}
@media (prefers-reduced-motion: no-preference) {
  .undrawn-ui .controls button:enabled:active, .undrawn-ui .menu-actions-hero button:enabled:active { transform: translateY(1px); }
}
@media (forced-colors: active) {
  .undrawn-ui .menu-settings input { appearance: auto; }
  .undrawn-ui .menu-settings input::before { display: none; }
}
`;
