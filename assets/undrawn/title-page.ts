/** Original lettering. The star in the gutter is the mark on the goal tile.
 * Keep the name in the DOM as well for speech and text-only rendering. */
export const titleMark = `
  <svg class="title-mark" aria-hidden="true" viewBox="0 0 232 97" fill="currentColor">
    <path d="M13 22h60l6-7 10 8-2 2H14zM5 44h77l6-7 10 8-2 2H6z"/>
    <path d="M45 3l13 3-4 3v82l-9 3 .6-44V17z"/>
    <path d="M41 45h10C40 64 23 79 2 87l-1-2C18 75 33 61 41 45ZM55 45Q70 68 99 76v2q-7 2-10 8Q67 75 52 47z"/>
    <path d="M155 3l10 5-4 2-20 27 16-2 8-13 9 5-4 2-27 32 24-5 .4 2-30 12-4-8 5-3 16-21-18 6-4-8 5-2Q150 15 155 3ZM132 81l35-9 .4 2-29 15-2 3z"/>
    <path d="M195 3l11 5-3 2Q212 26 232 32v2q-5 1-8 7-16-10-23-29-13 21-37 33l-1-2Q186 26 195 3Z"/>
    <path d="M176 38h28l5-6 9 7-2 2h-39zM166 55h50l6-7 9 8-2 2h-62z"/>
    <path d="M190 57h12l-4 3-19 21 39-3 .5 2-44 10-3 3-5-10 6-2Q185 68 190 57ZM206 66q20 9 22 20c0 6-6 8-9 2q-3-11-14-21z"/>
    <path fill="#B47A28" d="M115 31c1.6 11 3.5 14 13 16-9.5 2-11.4 5-13 16-1.6-11-3.5-14-13-16 9.5-2 11.4-5 13-16Z"/>
  </svg>`;

/** On the title page the real canvas occupies its normal grid track. In-game
 * menus share the same controls and focus handling but use the smaller dialog. */
export const titleStyles = `
.undrawn-ui .title-mark { display: none; }
.undrawn-ui[data-opening] :is(#sidebar > *, #world-area > *) { visibility: hidden; }
.undrawn-ui[data-opening] #sidebar { background: #F9F6EF; backdrop-filter: none; }
.undrawn-ui[data-opening] .menu:has([data-page="home"]):not([hidden]) {
  display: grid; grid-template-columns: inherit; grid-template-rows: inherit; align-items: stretch;
  padding: 0; background: none; backdrop-filter: none;
}
.undrawn-ui[data-opening] .menu::before { display: none; }
.undrawn-ui[data-opening] .menu-card[data-page="home"] {
  --title-gap: clamp(22px, 4.2vh, 52px);
  --title-size: clamp(126px, 13vw, 184px);
  --menu-inset: clamp(22px, 3.5vw, 58px);
  grid-column: 2; display: flex; flex-direction: column; align-items: center;
  justify-content: safe center; width: 100%; height: 100%; max-height: none;
  padding: max(18px, env(safe-area-inset-top)) var(--menu-inset) max(18px, env(safe-area-inset-bottom));
  border: 0; border-radius: 0; color: var(--u-deep); background: #FAF7EF;
  box-shadow: -10px 0 40px #0C192D2B; scroll-padding-block: 12px; overscroll-behavior: contain;
}
.undrawn-ui[data-opening] .menu-card[data-page="home"] .menu-hero {
  position: static; flex: none; margin: 0 0 var(--title-gap); padding: 0; min-height: 0;
  background: none; justify-content: center;
}
.undrawn-ui[data-opening] #menu-brand {
  display: flex; flex-direction: column; align-items: center; gap: 11px;
  line-height: 1.1; letter-spacing: .34em; padding-left: .34em; color: #805B27;
  font-size: calc(var(--title-size) * .108); font-weight: 600;
}
.undrawn-ui[data-opening] #menu-brand span, .undrawn-ui[data-opening] .menu-close:disabled { display: none; }
.undrawn-ui[data-opening] .title-mark { display: block; margin-left: -.34em; color: var(--u-deep); width: var(--title-size); }
.undrawn-ui[data-opening] #menu-home { width: min(100%, 380px); flex: none; }
.undrawn-ui[data-opening] .menu-intro {
  text-align: center; margin: 0 0 var(--title-gap); line-height: 1.55; text-wrap: balance;
  font-size: calc(14px * var(--u-font-scale)); letter-spacing: .04em; color: #485B68;
}
.undrawn-ui[data-opening] .menu-actions-hero { margin-bottom: var(--title-gap); }
.undrawn-ui[data-opening] .menu-actions-hero .menu-primary { min-height: 60px; font-size: calc(16px * var(--u-font-scale)); }
.undrawn-ui[data-opening] .menu-entries button { min-height: 60px; padding-inline: 6px; font-size: calc(15px * var(--u-font-scale)); }
.undrawn-ui[data-opening] .menu-entries small { font-size: calc(13px * var(--u-font-scale)); font-variant-numeric: tabular-nums; }
.undrawn-ui[data-opening] .menu-entries .mark { color: #886023; }
@media (max-width: 740px) {
  .undrawn-ui[data-opening] .menu-card[data-page="home"] { --menu-inset: clamp(14px, 4vw, 24px); }
  .undrawn-ui[data-opening] .menu-entries button { font-size: calc(14px * var(--u-font-scale)); padding-inline: 3px; column-gap: 7px; }
  .undrawn-ui[data-opening] .menu-entries small { font-size: calc(12px * var(--u-font-scale)); }
}
@media (max-width: 560px) {
  .undrawn-ui[data-opening] { grid-template-rows: minmax(0, 1fr) min(75%, calc(clamp(310px, 46vh, 420px) + env(safe-area-inset-bottom))); }
  .undrawn-ui[data-opening] .menu-card[data-page="home"] {
    grid-column: 1; grid-row: 2; --title-gap: clamp(10px, 1.75vh, 18px);
    --title-size: clamp(91px, 14vh, 134px);
    padding-block: 12px max(10px, env(safe-area-inset-bottom)); box-shadow: 0 -10px 30px #0C192D2B;
  }
}
@media (max-width: 560px), (max-height: 560px) {
  .undrawn-ui[data-opening] .menu-entries button { min-height: clamp(44px, 6.1vh, 52px); padding-block: 6px; }
  .undrawn-ui[data-opening] .menu-actions-hero .menu-primary { min-height: 50px; padding-block: 6px; }
  .undrawn-ui[data-opening] .menu-intro { font-size: calc(13px * var(--u-font-scale)); }
  .undrawn-ui[data-opening] #menu-brand { gap: 6px; }
}
@media (min-width: 561px) and (max-height: 560px) {
  .undrawn-ui[data-opening] .menu-card[data-page="home"] {
    --title-gap: clamp(8px, 2.6vh, 14px); --title-size: clamp(88px, 25vh, 120px); padding-block: 10px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .undrawn-ui[data-opening] .menu-card[data-page="home"] .title-mark { animation: ink-title .65s cubic-bezier(.16,1,.3,1) backwards; }
  @keyframes ink-title { from { opacity: .58; transform: translateY(5px); } to { opacity: 1; transform: none; } }
}
`;
