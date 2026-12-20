/**
 * CDP smoke test for UNDRAWN.
 *
 * Drives an already-running Chrome over the DevTools Protocol instead of
 * spawning a new browser process (which the local sandbox blocks). It loads
 * the live preview, inspects the real DOM, captures console errors, and plays
 * the campaign's pages with hard assertions: no-op/double commits, ghost-voxel
 * conflicts, undo/reset, hover-independent camera pan/zoom, resident colouring,
 * the par target, post-rewrite diagnosis and the phase quick-reference. Exits
 * non-zero on any failure and saves screenshots of every interesting state.
 *
 * Usage:
 *   node scripts/cdp-smoke.mjs
 * Env: CDP_URL (default http://localhost:9222), GAME_URL (default http://localhost:55999/),
 *      SHOT_PATH (default artifacts/acceptance/undrawn-cdp.png), KEEP_TAB=1 to leave the tab open.
 *
 * This is a SUPPLEMENTARY regression, not the official acceptance path: it needs
 * an externally started Chrome with --remote-debugging-port=9222 and a static
 * preview of dist/. Official acceptance is `pnpm play` / `pnpm verify`.
 */
import fs from 'node:fs';
import path from 'node:path';

const CDP = process.env.CDP_URL || 'http://localhost:9222';
const GAME = process.env.GAME_URL || 'http://localhost:55999/';
// Animation coordinates are DEBUG-ONLY telemetry. The UI opts in through the
// query string, so a normal player session never writes them into the DOM.
// `play=1` is the documented "skip the opening" entry (deep links / harnesses).
// `turn=0` silences the page-turn veil for the screenshot passes below, which
// capture frames right after a level switch; the B4 section and the page-turn
// section run WITHOUT it, so the light itself is asserted there.
const GAME_TELEMETRY = `${GAME}${GAME.includes('?') ? '&' : '?'}telemetry=1&play=1&turn=0`;
const SHOT = process.env.SHOT_PATH || path.join('artifacts', 'acceptance', 'undrawn-cdp.png');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  fs.mkdirSync(path.dirname(SHOT), { recursive: true });
  // Always start from a fresh tab: navigating a hung tab to the same URL does
  // not restart its blocked page, which makes stale 33% loaders look like bugs.
  let list;
  try {
    list = await fetch(`${CDP}/json/list`).then((r) => r.json());
  } catch (error) {
    throw new Error(`CDP endpoint ${CDP} unreachable (${error.message}). Start Chrome with --remote-debugging-port=9222 or set CDP_URL.`);
  }
  for (const t of list.filter((t) => t.type === 'page' && t.url.startsWith(GAME))) {
    await fetch(`${CDP}/json/close/${t.id}`).catch(() => {});
  }
  const tab = await fetch(`${CDP}/json/new?${encodeURIComponent(GAME_TELEMETRY)}`, { method: 'PUT' }).then((r) => r.json());
  if (!tab?.webSocketDebuggerUrl) throw new Error('No CDP target with WebSocket');

  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let seq = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(`${r.exceptionDetails.text}: ${r.exceptionDetails.exception?.description || ''}`);
    }
    return r.result.value;
  };
  const collectErrors = () => events
    .filter((e) => e.method === 'Runtime.exceptionThrown'
      || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
      || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error'))
    .map((e) => e.method === 'Runtime.exceptionThrown'
      ? `exception: ${e.params.exceptionDetails?.text} ${e.params.exceptionDetails?.exception?.description || ''}`
      : e.method === 'Log.entryAdded'
        ? `log: ${e.params.entry.text}`
        : `console: ${e.params.args?.map((a) => a.value || a.description).join(' ')}`);

  // Hard assertions: this script must exit non-zero when the game misbehaves.
  const failures = [];
  const check = (name, cond, detail) => {
    if (!cond) failures.push(`${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`);
  };

  await send('Page.enable');
  await send('Runtime.enable');

  // Record every postMessage the UI sends, so we can assert the camera action.
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__undrawnSent=[];const _pm=MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage=function(m,...r){try{window.__undrawnSent.push(JSON.parse(JSON.stringify(m)))}catch(e){}return _pm.call(this,m,...r)};`,
  });
  await send('Page.navigate', { url: GAME_TELEMETRY });

  let ready = false;
  for (let i = 0; i < 120; i += 1) {
    await sleep(500);
    try {
      ready = await evaluate(`!!document.querySelector('.undrawn-ui')`);
      if (ready) break;
    } catch { /* still loading */ }
  }
  if (!ready) {
    const body = await evaluate(`document.body?.innerText?.slice(0,600) || ''`).catch(() => '');
    const consoleAll = events
      .filter((e) => e.method === 'Runtime.consoleAPICalled')
      .map((e) => `${e.params.type}: ${e.params.args?.map((a) => a.value || a.description).join(' ')}`)
      .slice(-30);
    throw new Error(`Game UI did not mount within 60s. errors=${JSON.stringify(collectErrors())} console=${JSON.stringify(consoleAll)} body=${JSON.stringify(body)}`);
  }
  await sleep(2500); // let engine/WASM initialise and first state arrive

  const dom = await evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    const canvas = q('canvas');
    const commit = q('#commit');
    const dock = q('.dock');
    const r = commit?.getBoundingClientRect();
    return {
      title: document.title,
      viewport: [innerWidth, innerHeight],
      canvas: !!canvas,
      canvasSize: canvas ? [canvas.width, canvas.height] : null,
      viewPanels: document.querySelectorAll('#views .view-panel').length,
      axisLabels: document.querySelectorAll('.axis-label').length,
      dock: !!dock,
      commitInDock: !!dock?.contains(commit),
      commitOnScreen: r ? r.top >= 0 && r.bottom <= innerHeight : false,
      level: q('#level-title')?.textContent,
      writes: q('#writes')?.textContent,
      progress: q('#progress')?.textContent,
      pixelCount: document.querySelectorAll('.pixel').length,
      editableCount: document.querySelectorAll('.pixel.editable').length,
      bodyText: document.body?.innerText?.slice(0, 400) || '',
      layout: (() => {
        const s = document.querySelector('.sidebar-scroll');
        const views = document.querySelector('#views');
        const sr = s.getBoundingClientRect();
        const panels = [...document.querySelectorAll('#views .view-panel')];
        const px = document.querySelector('.pixel');
        return {
          visiblePanels: panels.filter((p) => { const r = p.getBoundingClientRect(); return r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1; }).length,
          overflowY: s.scrollHeight - s.clientHeight,
          overflowX: views.scrollWidth - views.clientWidth,
          cell: px ? Math.round(px.getBoundingClientRect().width) : 0,
          layoutClass: views.className,
        };
      })(),
      rail: (() => {
        const n = document.querySelector('#rail-note');
        const s = document.querySelector('.sidebar-scroll');
        const dock = document.querySelector('.dock');
        if (!n || !s || !dock) return null;
        const nr = n.getBoundingClientRect();
        return {
          height: Math.round(nr.height),
          ratio: +(nr.height / s.clientHeight).toFixed(2),
          density: n.dataset.density,
          aboveDock: nr.bottom <= dock.getBoundingClientRect().top + 1,
          ruleOverflowY: (() => {
            const rule = n.querySelector('.rule');
            return rule ? rule.scrollHeight - rule.clientHeight : -1;
          })(),
          fontSizes: Object.fromEntries(['.formula-note', '.legend', '.rule-goal', '.rule-points']
            .map((selector) => {
              const node = n.querySelector(selector);
              return [selector, node ? parseFloat(getComputedStyle(node).fontSize) : 0];
            })),
          formula: document.querySelector('#rail-note .formula')?.textContent || '',
          goal: document.querySelector('#rule-goal')?.textContent || '',
          legendCount: document.querySelectorAll('#rail-note .legend span').length,
          endingInWorldArea: document.querySelector('#world-area').contains(document.querySelector('#ending')),
        };
      })(),
      guideVisible: !document.querySelector('#guide')?.hidden,
      guideText: document.querySelector('#guide')?.textContent || '',
      readout: document.querySelector('#world-readout')?.textContent || '',
      canvasShift: getComputedStyle(document.documentElement).getPropertyValue('--undrawn-canvas-shift').trim(),
      cameraDistance: +(document.querySelector('#world-area').dataset.cameraDistance || 0),
      pixelStyling: (() => {
        const e = document.querySelector('.pixel.editable');
        const l = document.querySelector('.pixel.locked');
        if (!e || !l) return null;
        const ce = getComputedStyle(e), cl = getComputedStyle(l);
        const alpha = (c) => { const parts = c.slice(c.indexOf('(') + 1, c.lastIndexOf(')')).split(',');
          return parts.length > 3 ? Number(parts[3]) : 1; };
        return {
          editableCount: document.querySelectorAll('.pixel.editable').length,
          lockedCount: document.querySelectorAll('.pixel.locked').length,
          editableBorder: ce.borderTopColor, lockedBorder: cl.borderTopColor,
          editableDash: ce.borderTopStyle,
          editableGold: ce.borderTopColor.includes('186, 117, 23'),
          cornerDot: getComputedStyle(e, '::after').backgroundColor,
          crossColor: getComputedStyle(l, '::after').color,
          crossAlpha: alpha(getComputedStyle(l, '::after').color),
        };
      })(),
    };
  })()`);

  check('canvas mounted', dom.canvas);
  check('three drawing editors', dom.viewPanels === 3, dom.viewPanels);
  check('axis tick labels', dom.axisLabels > 0, dom.axisLabels);
  check('controls docked', dom.commitInDock && dom.dock);
  check('commit visible in viewport', dom.commitOnScreen);
  check('all three drawings fit on one screen', dom.layout.visiblePanels === 3, dom.layout);
  check('no vertical scrolling in drawing area', dom.layout.overflowY <= 2, dom.layout);
  check('no horizontal scrolling in drawing area', dom.layout.overflowX <= 2, dom.layout);
  check('pixel size bounded and clickable', dom.layout.cell >= 16 && dom.layout.cell <= 42, dom.layout);
  check('level 01 tutorial visible', dom.guideVisible && dom.guideText.includes('改写世界'), dom.guideText);
  check('rail plate fills the former empty half', !!dom.rail && dom.rail.ratio >= 0.3, dom.rail);
  check('rail plate carries the voxel formula',
    !!dom.rail && dom.rail.formula.includes('F(x,y)') && dom.rail.formula.includes('S(z,y)'), dom.rail);
  check('rail plate has a 3D legend', !!dom.rail && dom.rail.legendCount === 4, dom.rail);
  check('rail plate states the level goal', !!dom.rail && dom.rail.goal.includes('居民抵达终点'), dom.rail);
  check('rail rule card does not overflow', !!dom.rail && dom.rail.ruleOverflowY <= 2, dom.rail);
  if (dom.viewport[0] >= 561 && dom.viewport[1] >= 701 && dom.rail?.density === 'full') {
    check('roomy rail body copy is at least 12px',
      Object.values(dom.rail.fontSizes).every((size) => size >= 12), dom.rail.fontSizes);
  }
  check('rail plate never overlaps the dock', !!dom.rail && dom.rail.aboveDock, dom.rail);
  check('closing line floats over the 3D scene',
    !!dom.rail && dom.rail.endingInWorldArea, dom.rail);
  check('coordinate readout explains the grid', dom.readout.includes('(x, z)'), dom.readout);
  check('canvas centred on the 3D area', dom.canvasShift !== '' && dom.canvasShift !== '0px', dom.canvasShift);
  // A 3x1 level must not be framed at the same distance as a 7x7 level;
  // otherwise its two blocks float as specks in an empty field.
  check('compact level framed close to its blocks',
    dom.cameraDistance > 4 && dom.cameraDistance < 7, dom.cameraDistance);
  // On a 7x7 sheet the 2-3 editable cells are surrounded by ~140 locked ones.
  // They must stand out by shape AND colour, while the locked hatch recedes.
  check('editable cells stand out from the locked grid',
    !!dom.pixelStyling && dom.pixelStyling.editableCount > 0
    && dom.pixelStyling.editableCount < dom.pixelStyling.lockedCount
    && dom.pixelStyling.editableDash === 'dashed'
    && dom.pixelStyling.editableBorder !== dom.pixelStyling.lockedBorder
    && dom.pixelStyling.editableGold
    && dom.pixelStyling.cornerDot !== 'rgba(0, 0, 0, 0)', dom.pixelStyling);
  check('locked cross marks are quieter than editable strokes',
    !!dom.pixelStyling && dom.pixelStyling.crossAlpha > 0 && dom.pixelStyling.crossAlpha < 0.4,
    dom.pixelStyling?.crossColor);

  // Hovering an editable pixel must name the exact 3D column it controls.
  const hoverReadout = await evaluate(`(() => {
    const p = document.querySelector('.pixel.editable');
    if (!p) return '';
    p.dispatchEvent(new MouseEvent('mouseenter'));
    return document.querySelector('#world-readout').textContent;
  })()`);
  check('hover maps a pixel to its 3D column',
    hoverReadout.includes('F(1,0)') && hoverReadout.includes('所有 z'), hoverReadout);

  // No-op rewrite must be impossible from the UI and never count.
  const before = await evaluate(`({
    w: document.querySelector('#writes').textContent,
    p: document.querySelector('#progress strong')?.textContent || '',
    disabled: document.querySelector('#commit').disabled
  })`);
  check('commit disabled on an unchanged draft', before.disabled === true);
  const emptyWrites = await evaluate(`(() => {
    const b=document.querySelector('#commit'); b.click(); b.click();
    return document.querySelector('#writes').textContent;
  })()`);
  check('empty rewrite never counts', emptyWrites === '0', emptyWrites);

  // L01's locked-on T/S pixels are already lit but still permit no voxel.
  // The tutorial card must keep that fact instead of silently filtering it.
  const l01Guide = await evaluate(`(() => {
    const g = document.querySelector('#guide');
    return { hidden: g.hidden, text: g.textContent || '' };
  })()`);
  check('L01 explains why lit locked pixels still produce no voxel',
    !l01Guide.hidden && l01Guide.text.includes('T(1,0)')
    && l01Guide.text.includes('S(0,0)') && l01Guide.text.includes('三张图纸'), l01Guide);

  // Both realms must agree on the protocol version, and debug telemetry must
  // be an explicit opt-in rather than a permanent production channel.
  const proto = await evaluate(`(() => {
    const sent = window.__undrawnSent || [];
    const v = Number(document.querySelector('#world-area').dataset.protocolVersion);
    return {
      count: sent.length, version: v,
      bad: sent.filter((m) => m.version !== v).length,
      ready: sent.find((m) => m.kind === 'ready') || null,
    };
  })()`);
  check('every UI message is versioned and telemetry is opt-in',
    proto.count >= 2 && proto.version >= 3 && proto.bad === 0 && !!proto.ready
    && proto.ready.telemetry === true && new URL(GAME_TELEMETRY).search.includes('telemetry=1'),
    proto);

  // --- Accessibility & structure reuse (B3) -------------------------------
  const a11y = await evaluate(`(() => {
    const p = document.querySelector('.pixel[data-view="F"][data-a="1"][data-b="0"]');
    const focusRule = [...document.styleSheets].some((sheet) => {
      try { return [...sheet.cssRules].some((r) => r.cssText.includes(':focus-visible')); }
      catch { return false; }
    });
    return { focusRule, pressed: p.getAttribute('aria-pressed'),
      shortcutSheet: !!document.querySelector('#shortcut-detail'),
      pickerAvailable: !!document.querySelector('#level-select')?.offsetWidth,
      nextHidden: document.querySelector('#next').hidden };
  })()`);
  check('keyboard controls expose a focus ring, pressed state and shortcuts',
    a11y.focusRule && a11y.pressed === 'false' && a11y.shortcutSheet, a11y);
  check('free selection remains available without a duplicate skip control',
    a11y.pickerAvailable && a11y.nextHidden, a11y);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }))`);
  await sleep(550);
  const bracketNext = await evaluate(`document.querySelector('#level-title').textContent`);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }))`);
  await sleep(550);
  const bracketBack = await evaluate(`document.querySelector('#level-title').textContent`);
  check('keyboard [ / ] switch levels and come back',
    bracketNext.includes('02') && bracketBack.includes('01'), { bracketNext, bracketBack });

  // Exercise level 01: open F(1,0), commit, and read the resulting HUD.
  await evaluate(`window.__undrawnPixel = document.querySelector('.pixel[data-view="F"][data-a="1"][data-b="0"]')`);
  const clicked = await evaluate(`(() => {
    const p = document.querySelector('.pixel[data-view="F"][data-a="1"][data-b="0"]');
    if (!p || p.disabled) return false;
    p.click(); return true;
  })()`);
  await sleep(400);
  const previewText = await evaluate(`document.querySelector('#hint')?.textContent || ''`);
  // A state change must NOT rebuild the three sheets: the very same button
  // survives, so keyboard focus cannot be thrown back to <body>.
  const reused = await evaluate(`(() => {
    const p = document.querySelector('.pixel[data-view="F"][data-a="1"][data-b="0"]');
    return { sameNode: window.__undrawnPixel === p, on: p.classList.contains('on'),
      pressed: p.getAttribute('aria-pressed') };
  })()`);
  check('a toggle updates state in place without rebuilding the sheets',
    reused.sameNode && reused.on && reused.pressed === 'true', reused);
  // Double-click: the second commit sees an unchanged draft and is refused.
  await evaluate(`(() => { const b=document.querySelector('#commit'); b.click(); b.click(); })()`);
  await sleep(200);
  // While the resident is still walking, the ending card / primary "next" /
  // filled arrival dots must NOT have appeared yet.
  const duringL01 = await evaluate(`({
    animPhase: document.querySelector('#anim-status').dataset.phase || '',
    animHidden: document.querySelector('#anim-status').hidden,
    ending: document.querySelector('#ending').classList.contains('show'),
    nextPrimary: document.querySelector('#next').classList.contains('primary'),
    arrivedDots: document.querySelectorAll('#progress .resident-dot.arrived').length,
    pendingCount: !!document.querySelector('#progress strong.pending'),
    pos: document.querySelector('#anim-status').dataset.pos || ''
  })`);
  check('completion beat waits for the walking animation',
    !duringL01.animHidden && duringL01.animPhase !== ''
      && !duringL01.ending && !duringL01.nextPrimary, duringL01);
  check('HUD does not claim arrival mid-walk',
    duringL01.arrivedDots === 0 && duringL01.pendingCount, duringL01);
  await sleep(1300); // let the animation settle before reading the closing beat
  const after = await evaluate(`({
    w:document.querySelector('#writes').textContent,
    p:document.querySelector('#progress strong')?.textContent || '',
    msg:document.querySelector('#message')?.textContent || '',
    ending:document.querySelector('#ending')?.classList.contains('show') || false
  })`);
  check('level 01 solved in one rewrite', after.w === '1', after);
  check('level 01 resident arrived', after.p === '1 / 1', after.p);
  check('level 01 ending shown', after.ending);
  check('rapid double commit counts once', after.w === '1', after.w);
  check('preview hint present', previewText.includes('预览'), previewText);
  const solvedBeat = await evaluate(`({
    guideHidden: document.querySelector('#guide').hidden,
    nextPrimary: document.querySelector('#next').classList.contains('primary'),
    commitPrimary: document.querySelector('#commit').classList.contains('primary'),
    endingText: document.querySelector('#ending').textContent,
    endingInWorldArea: document.querySelector('#world-area').contains(document.querySelector('#ending')),
    endingOnScreen: (() => {
      const e = document.querySelector('#ending');
      const r = e.getBoundingClientRect();
      return getComputedStyle(e).display !== 'none' && r.width > 0 && r.height > 0
        && r.top >= 0 && r.bottom <= innerHeight;
    })(),
    closingMode: document.querySelector('#rail-note').dataset.mode,
    closingVisible: (() => {
      const c = document.querySelector('#clear-card');
      return getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().height > 60;
    })(),
    closingRatio: (() => {
      const n = document.querySelector('#rail-note').clientHeight;
      const c = document.querySelector('#clear-card').getBoundingClientRect().height;
      return n > 0 ? +(c / n).toFixed(2) : 0;
    })(),
    closingNoClipping: (() => {
      const c = document.querySelector('#clear-card');
      const f = document.querySelector('.clear-foot').getBoundingClientRect();
      return c.scrollHeight <= c.clientHeight + 2 && f.bottom <= c.getBoundingClientRect().bottom + 2;
    })(),
    ruleHidden: getComputedStyle(document.querySelector('#rail-note .rule')).display === 'none',
    seal: getComputedStyle(document.querySelector('#clear-card'), '::after').content,
    snapshotCount: document.querySelectorAll('#clear-views .clear-view').length,
    snapshotOnCells: document.querySelectorAll('#clear-views .clear-view-grid i.on').length,
    metrics: document.querySelector('.clear-metrics').innerText.replace(/\s+/g, ' ').trim(),
    summary: (() => {
      const s = document.querySelector('#clear-summary');
      const cs = getComputedStyle(s);
      return { visible: cs.display !== 'none' && s.getBoundingClientRect().height > 0,
        text: s.textContent, mode: document.querySelector('#rail-note').dataset.mode };
    })(),
    endingGap: Math.round(document.querySelector('.world-info').getBoundingClientRect().top
      - document.querySelector('#ending').getBoundingClientRect().bottom),
  })`);
  check('tutorial steps aside once the level is solved', solvedBeat.guideHidden, solvedBeat);
  check('next level becomes the primary action',
    solvedBeat.nextPrimary && !solvedBeat.commitPrimary, solvedBeat);
  check('one closing line, readable, no duplicated completion text',
    solvedBeat.endingInWorldArea && solvedBeat.endingOnScreen
      && solvedBeat.endingText.includes('世界便有了形状')
      && !solvedBeat.endingText.includes('下一关'),
    solvedBeat);
  // The solved rail must be a filled closing plate, not an empty half and not
  // the teaching card still talking about a goal that has already been met.
  // The default CDP viewport is short, so the plate may legitimately pick the
  // compact tier; both tiers must fill the rail and retire the teaching card.
  check('solved rail becomes a filled closing plate',
    solvedBeat.closingVisible
      && (solvedBeat.closingMode === 'full' || solvedBeat.closingMode === 'compact')
      && solvedBeat.closingRatio >= 0.8 && solvedBeat.ruleHidden
      && solvedBeat.closingNoClipping, solvedBeat);
  check('closing plate shows the final three drawings and the score',
    solvedBeat.snapshotCount === 3 && solvedBeat.snapshotOnCells > 0
      && solvedBeat.metrics.includes('1') && solvedBeat.metrics.includes('1/1'), solvedBeat);
  check('the roomy closing plate carries a vermilion completion seal',
    solvedBeat.seal.includes('成'), solvedBeat.seal);
  // The compact closing plate cannot fit the snapshots, so it carries a real
  // one-line score instead of an empty white middle.
  check('compact closing plate carries a score line',
    solvedBeat.summary.mode !== 'compact' || (solvedBeat.summary.visible
      && solvedBeat.summary.text.includes('1 次改写')
      && solvedBeat.summary.text.includes('1/1 居民抵达')
      && solvedBeat.summary.text.includes('3 个体素')), solvedBeat.summary);
  // Positive gap proves the two boxes do not intersect; keep a small margin
  // without pinning an exact pixel count that font metrics could shift.
  check('closing line keeps clear of the coordinate hints',
    solvedBeat.endingGap >= 10, solvedBeat.endingGap);
  const solvedShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(SHOT.replace(/\.png$/, '-l1-solved.png'), Buffer.from(solvedShot.data, 'base64'));

  // Undo restores full state; reset clears the level.
  await evaluate(`document.querySelector('#undo').click()`);
  await sleep(500);
  const undone = await evaluate(`({
    w:document.querySelector('#writes').textContent,
    p:document.querySelector('#progress strong')?.textContent || '',
    undoDisabled:document.querySelector('#undo').disabled
  })`);
  check('undo restores writes and progress', undone.w === '0' && undone.p === '0 / 1', undone);
  check('undo disables with empty history', undone.undoDisabled === true);
  await evaluate(`document.querySelector('#reset').click()`);
  await sleep(400);
  const resetWrites = await evaluate(`document.querySelector('#writes').textContent`);
  check('reset clears writes', resetWrites === '0', resetWrites);

  // Wheel must emit action:'zoom', never 'reset' (the old bug).
  await evaluate(`(() => {
    window.__undrawnSent=[];
    const area=document.querySelector('#world-area');
    area.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true,cancelable:true}));
  })()`);
  await sleep(300);
  const wheelMsgs = await evaluate(`window.__undrawnSent.filter(m=>m&&m.kind==='camera')`);

  // Right-button drag must pan (not rotate). Use real CDP mouse input so the
  // browser produces genuine pointer events with a capturable pointer id.
  await evaluate(`window.__undrawnSent=[]`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 200, y: 200, button: 'right', buttons: 2, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 230, y: 215, button: 'right', buttons: 2 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 230, y: 215, button: 'right', buttons: 0, clickCount: 1 });
  await sleep(250);
  const panMsgs = await evaluate(`window.__undrawnSent.filter(m=>m&&m.kind==='camera'&&m.action==='pan')`);
  check('right-drag emits camera pan', panMsgs.length > 0, panMsgs);

  const clickTab = async (id) => {
    await evaluate(`document.querySelector('.menu-level[data-level="${id}"]')?.click()`);
    await sleep(500);
  };
  const clickPixel = async (view, a, b) => {
    const ok = await evaluate(`(() => {
      const p = document.querySelector('.pixel[data-view="${view}"][data-a="${a}"][data-b="${b}"]');
      if (!p || p.disabled) return false;
      p.click(); return true;
    })()`);
    // Let the engine's state echo rebuild the editors before the next click.
    await sleep(140);
    return ok;
  };
  // Sample the animation card while a rewrite plays. `data-pos` is the live
  // world coordinate of a walking resident, so distinct values prove the
  // sphere is interpolated frame by frame instead of teleporting.
  const animProbe = `(() => { const e=document.querySelector('#anim-status'); return {
    hidden: e.hidden, phase: e.dataset.phase||'', pos: e.dataset.pos||'',
    text: e.textContent.trim(), walking: document.querySelector('#progress').classList.contains('walking')
  }; })()`;
  const animationSamples = [];
  const commit = async () => {
    // The commit button is disabled until the engine confirms a draft change;
    // clicking too early silently drops the request (a real rapid-click race).
    let enabled = false;
    for (let i = 0; i < 25; i += 1) {
      enabled = await evaluate(`!document.querySelector('#commit').disabled`);
      if (enabled) break;
      await sleep(100);
    }
    check('commit enabled before click', enabled);
    await evaluate(`document.querySelector('#commit').click()`);
    const samples = [];
    for (let i = 0; i < 9; i += 1) {
      samples.push(await evaluate(animProbe));
      await sleep(110);
    }
    animationSamples.push({ level: await evaluate(`document.querySelector('#level-title').textContent`), samples });
    await sleep(900);
  };
  const status = () => evaluate(`({
    level: document.querySelector('#level-title')?.textContent,
    writes: document.querySelector('#writes')?.textContent,
    progress: document.querySelector('#progress strong')?.textContent || document.querySelector('#progress')?.textContent,
    message: document.querySelector('#message')?.textContent || '',
    ending: document.querySelector('#ending')?.classList.contains('show') || false
  })`);

  const playthrough = {};
  // --- Level 02 ---
  await clickTab('02');
  const guideHidden = await evaluate(`document.querySelector('#guide').hidden`);
  check('tutorial only on level 01', guideHidden === true, guideHidden);
  playthrough.level02Start = await status();
  playthrough.level02Toggles = [
    await clickPixel('F', 1, 0),
    await clickPixel('T', 1, 2),
  ];
  await commit();
  playthrough.level02End = await status();
  check('level 02 solved in one rewrite', playthrough.level02End.writes === '1', playthrough.level02End);
  check('level 02 ending shown', playthrough.level02End.ending);
  check('level 02 never breaches protected space', !playthrough.level02End.message.includes('保护空间'));

  // --- Level 04: prove the ghost voxel is caught BEFORE committing ---
  await clickTab('04');
  const largeLevelDistance = await evaluate(`+(document.querySelector('#world-area').dataset.cameraDistance || 0)`);
  check('7x7 level framed wider than a compact level',
    largeLevelDistance > 10 && largeLevelDistance > dom.cameraDistance + 4,
    { compact: dom.cameraDistance, large: largeLevelDistance });
  playthrough.level04Start = await status();
  const conflictToggles = [
    await clickPixel('F', 3, 2),
    await clickPixel('T', 3, 3),
    await clickPixel('S', 3, 2),
  ];
  await sleep(450);
  const conflictState = await evaluate(`({
    conflict: document.querySelector('#conflict')?.textContent || '',
    active: document.querySelector('#conflict')?.classList.contains('active') || false,
    blocked: document.querySelector('#commit')?.classList.contains('blocked') || false
  })`);
  check('all three conflict pixels toggled', conflictToggles.every(Boolean), conflictToggles);
  check('ghost voxel warned before commit', conflictState.active && conflictState.conflict.includes('3,2,3'), conflictState);
  check('commit button marked blocked', conflictState.blocked, conflictState);
  const duplicated = await evaluate(`({
    msg: document.querySelector('#message')?.textContent.trim() || '',
    conflict: document.querySelector('#conflict')?.textContent.trim() || '',
  })`);
  check('the conflict reason is printed once, not duplicated in the status line',
    duplicated.msg === '' && duplicated.conflict.includes('保护空间'), duplicated);
  // The warning used to sit bottom-left and cover the lower blocks by ~35px on
  // short viewports; 16px bold text also broke words like "保/护空间". It now
  // lives in the clear top-left with a single readable line.
  const conflictCard = await evaluate(`(() => {
    const f = document.querySelector('#feedback'), c = document.querySelector('#conflict');
    const w = document.querySelector('#world-area'), g = document.querySelector('#guide');
    const a = document.querySelector('#anim-status'), i = document.querySelector('.world-info');
    const r = f.getBoundingClientRect(), wr = w.getBoundingClientRect();
    const hit = (e) => { if (!e || e.hidden || getComputedStyle(e).display === 'none') return 0;
      const b = e.getBoundingClientRect();
      return Math.max(0, Math.min(r.right, b.right) - Math.max(r.left, b.left))
        * Math.max(0, Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top)); };
    const cs = getComputedStyle(c), cs2 = getComputedStyle(f);
    return {
      conflictFlag: f.dataset.conflict, hidden: f.hidden,
      top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left),
      right: Math.round(r.right), worldH: Math.round(wr.height),
      worldBottom: Math.round(wr.bottom), viewportH: innerHeight,
      inUpperThird: r.bottom <= wr.top + wr.height * 0.3,
      onScreen: r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
      guideOverlap: hit(g), animOverlap: hit(a), worldInfoOverlap: hit(i),
      feedbackFont: cs2.fontSize, conflictFont: parseFloat(cs.fontSize),
      lineHeight: parseFloat(cs.lineHeight) || 16,
      textH: Math.round(c.getBoundingClientRect().height),
      text: c.textContent,
    };
  })()`);
  check('conflict warning stays clear of the 3D blocks',
    conflictCard.conflictFlag === 'true' && !conflictCard.hidden
    && conflictCard.inUpperThird && conflictCard.onScreen, conflictCard);
  check('conflict warning overlaps no other floating card',
    conflictCard.guideOverlap === 0 && conflictCard.animOverlap === 0
    && conflictCard.worldInfoOverlap === 0, conflictCard);
  check('conflict reason is one readable line',
    conflictCard.conflictFont <= 12 && conflictCard.textH <= conflictCard.lineHeight * 1.8
    && conflictCard.text.includes('保护空间 3,2,3'), conflictCard);
  // The red warning also grows the dock; the drawings must still fit.
  const conflictLayout = await evaluate(`(() => {
    const s = document.querySelector('.sidebar-scroll');
    const v = document.querySelector('#views');
    const sr = s.getBoundingClientRect();
    const panels = [...document.querySelectorAll('#views .view-panel')];
    return {
      dockH: Math.round(document.querySelector('.dock').getBoundingClientRect().height),
      railH: Math.round(document.querySelector('#rail-note').getBoundingClientRect().height),
      visiblePanels: panels.filter((p) => { const r = p.getBoundingClientRect(); return r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1; }).length,
      overflowY: s.scrollHeight - s.clientHeight,
      overflowX: v.scrollWidth - v.clientWidth,
      parts: [...document.querySelector('.status').children].map((c) => ({ id: c.id || c.className, h: Math.round(c.getBoundingClientRect().height), text: c.textContent.slice(0, 46) })),
    };
  })()`);
  check('three views fit while a conflict warning is shown',
    conflictLayout.visiblePanels === 3 && conflictLayout.overflowY <= 2 && conflictLayout.overflowX <= 2,
    conflictLayout);
  const conflictShot = SHOT.replace(/\.png$/, '-conflict.png');
  const shotC = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(conflictShot, Buffer.from(shotC.data, 'base64'));
  await commit();
  playthrough.level04Rejected = await status();
  check('illegal rewrite refused', playthrough.level04Rejected.writes === '0', playthrough.level04Rejected);
  check('refusal explains the reason exactly once, on the conflict card',
    playthrough.level04Rejected.message === ''
    && (await evaluate(`document.querySelector('#conflict').textContent`)).includes('保护空间'),
    playthrough.level04Rejected);

  // Reference two-rewrite solution.
  await evaluate(`document.querySelector('#reset').click()`);
  await sleep(450);
  playthrough.level04FirstToggles = [
    await clickPixel('F', 3, 2),
    await clickPixel('T', 3, 3),
  ];
  await commit();
  playthrough.level04Mid = await status();
  check('level 04 first rewrite delivers 2/3', playthrough.level04Mid.progress === '2 / 3', playthrough.level04Mid);
  playthrough.level04SecondToggles = [
    await clickPixel('T', 3, 3),
    await clickPixel('S', 3, 2),
  ];
  await commit();
  playthrough.level04End = await status();
  check('level 04 solved in exactly two rewrites',
    playthrough.level04End.writes === '2' && playthrough.level04End.progress === '3 / 3',
    playthrough.level04End);
  check('level 04 ending shown', playthrough.level04End.ending);
  // The ending banner grows the dock; the drawings must still fit afterwards.
  const solvedLayout = await evaluate(`(() => {
    const s = document.querySelector('.sidebar-scroll');
    const v = document.querySelector('#views');
    const sr = s.getBoundingClientRect();
    const panels = [...document.querySelectorAll('#views .view-panel')];
    return {
      dockH: Math.round(document.querySelector('.dock').getBoundingClientRect().height),
      railH: Math.round(document.querySelector('#rail-note').getBoundingClientRect().height),
      railRatio: +(document.querySelector('#rail-note').getBoundingClientRect().height / s.clientHeight).toFixed(2),
      visiblePanels: panels.filter((p) => { const r = p.getBoundingClientRect(); return r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1; }).length,
      overflowY: s.scrollHeight - s.clientHeight,
      overflowX: v.scrollWidth - v.clientWidth,
      cell: Math.round(document.querySelector('.pixel').getBoundingClientRect().width),
      endingOnScreen: (() => {
        const e = document.querySelector('#ending');
        const r = e.getBoundingClientRect();
        return getComputedStyle(e).display !== 'none' && r.width > 0
          && r.top >= 0 && r.bottom <= innerHeight;
      })(),
      railCollapsed: document.querySelector('#rail-note').classList.contains('collapsed'),
    };
  })()`);
  check('closing line stays readable even when the rule plate has no room',
    solvedLayout.endingOnScreen, solvedLayout);
  check('three views still fit with the ending shown',
    solvedLayout.visiblePanels === 3 && solvedLayout.overflowY <= 2 && solvedLayout.overflowX <= 2,
    solvedLayout);

  // Each resident must be distinguishable by colour AND label.
  const residentDots = await evaluate(`(() => [...document.querySelectorAll('#progress .resident-dot')].map((d) => ({
    label: d.textContent,
    color: getComputedStyle(d).borderTopColor,
    arrived: d.classList.contains('arrived'),
  })))()`);
  check('three resident dots', residentDots.length === 3, residentDots);
  check('A/B/C labels', residentDots.map((d) => d.label).join('') === 'ABC', residentDots);
  check('three distinct colours', new Set(residentDots.map((d) => d.color)).size === 3, residentDots);
  check('all residents arrived', residentDots.every((d) => d.arrived), residentDots);

  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));

  // --- Level 05: the time-order puzzle, three rewrites A -> C -> A ---
  await clickTab('05');
  playthrough.level05Start = await status();
  await clickPixel('F', 3, 0);
  await commit();
  playthrough.level05Step1 = await status();
  await clickPixel('F', 3, 0);
  await clickPixel('S', 3, 0);
  await commit();
  playthrough.level05Step2 = await status();
  await clickPixel('F', 3, 0);
  await clickPixel('S', 3, 0);
  await commit();
  playthrough.level05End = await status();
  check('level 05 not complete before third rewrite',
    !playthrough.level05Step1.ending && !playthrough.level05Step2.ending);
  check('level 05 solved in exactly three rewrites',
    playthrough.level05End.writes === '3' && playthrough.level05End.ending,
    playthrough.level05End);
  const shot4 = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(SHOT.replace(/\.png$/, '-l5.png'), Buffer.from(shot4.data, 'base64'));

  // --- Levels 08/09: 8-gate phase puzzles --------------------------------
  // Every phase is one F column + one S row; mixing incompatible phases
  // creates a ghost voxel and is refused. Each commit must switch the bridge,
  // so the shortest solutions are 4 and 5 rewrites (proven by the unit search).
  const phase = async (pairs) => {
    for (const [view, a, b] of pairs) await clickPixel(view, a, b);
    await commit();
  };
  await clickTab('08');
  playthrough.level08Start = await status();
  // Phase 1 delivers A to checkpoint 1 but leaves B (and A's next checkpoint)
  // waiting for a different bridge. The diagnosis must name that exact voxel.
  await phase([['F', 3, 0], ['S', 1, 0]]);
  const phase1Stuck = await evaluate(`(() => {
    const f = document.querySelector('#feedback').getBoundingClientRect();
    return { text: document.querySelector('#stuck').textContent.trim(),
      top: Math.round(f.top), bottom: Math.round(f.bottom),
      hidden: document.querySelector('#feedback').hidden,
      stuckFlag: document.querySelector('#feedback').dataset.stuck };
  })()`);
  playthrough.level08Phase1Stuck = phase1Stuck;
  check('post-rewrite diagnosis names the missing voxel, not a generic hint',
    phase1Stuck.text.includes('居民 A') && phase1Stuck.text.includes('居民 B')
    && phase1Stuck.text.includes('(5,0,4)') && phase1Stuck.text.includes('缺少支撑方块')
    && phase1Stuck.text.includes('可尝试') && !phase1Stuck.text.includes('提交一次改写')
    && phase1Stuck.stuckFlag === 'true' && !phase1Stuck.hidden && phase1Stuck.top < 100,
    phase1Stuck);
  check('diagnosis card stays clear of the blocks', phase1Stuck.bottom < 120, phase1Stuck);
  const phaseShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(SHOT.replace(/\.png$/, '-l8-phase1.png'), Buffer.from(phaseShot.data, 'base64'));
  await phase([['F', 3, 0], ['F', 5, 0], ['S', 1, 0], ['S', 4, 0]]);
  await phase([['F', 5, 0], ['F', 4, 0], ['S', 4, 0], ['S', 5, 0]]);
  await phase([['F', 4, 0], ['F', 1, 0], ['S', 5, 0], ['S', 3, 0]]);
  playthrough.level08End = await status();
  check('level 08 solved in exactly four phase switches',
    playthrough.level08End.writes === '4' && playthrough.level08End.progress === '2 / 2'
    && playthrough.level08End.ending, playthrough.level08End);
  const l8Clear = await evaluate(`(() => ({
    best: document.querySelector('#best').textContent,
    par: document.querySelector('#clear-par').textContent,
    parFlag: document.querySelector('#clear-par').dataset.par,
    summary: document.querySelector('#clear-summary').textContent,
    metric: document.querySelector('.clear-metrics').innerText.replace(/\\s+/g, ' ').trim(),
    noClipping: (() => { const c = document.querySelector('#clear-card');
      return c.scrollHeight <= c.clientHeight + 2; })(),
    footVisible: (() => { const f = document.querySelector('.clear-foot').getBoundingClientRect();
      const c = document.querySelector('#clear-card').getBoundingClientRect();
      return f.bottom <= c.bottom + 2; })(),
  }))()`);
  check('level 08 clear plate marks an optimal solve against the real minimum',
    l8Clear.best.includes('最优 4') && l8Clear.par.includes('最优解')
    && l8Clear.parFlag === 'best' && l8Clear.summary.includes('改写4 / 4'), l8Clear);
  check('closing plate never clips its own navigation line',
    l8Clear.noClipping && l8Clear.footVisible, l8Clear);
  const shot5 = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(SHOT.replace(/\.png$/, '-l8.png'), Buffer.from(shot5.data, 'base64'));

  // A tall rail should spend its space on the final three drawings instead of
  // becoming an almost empty white card with only three lines of text.
  for (const [w, h] of [[1440, 900], [1200, 740]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    const roomyClear = await evaluate(`(() => {
      const c = document.querySelector('#clear-card');
      const card = c.getBoundingClientRect();
      const foot = document.querySelector('.clear-foot').getBoundingClientRect();
      const shown = (e) => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().height > 0;
      const s = document.querySelector('#clear-summary').getBoundingClientRect();
      return {
        mode: document.querySelector('#rail-note').dataset.mode,
        fit: c.dataset.fit || '',
        rail: Math.round(document.querySelector('#rail-note').clientHeight),
        snapshots: document.querySelectorAll('#clear-views .clear-view').length,
        ledgerVisible: shown(document.querySelector('.clear-ledger')),
        cell: getComputedStyle(document.querySelector('#clear-views')).getPropertyValue('--mini-cell').trim(),
        noClipping: c.scrollHeight <= c.clientHeight + 2,
        footVisible: foot.height > 0 && foot.bottom <= card.bottom + 2,
        scoreVisible: shown(document.querySelector('.clear-metrics'))
          || (shown(document.querySelector('#clear-summary')) && s.bottom <= card.bottom + 2),
      };
    })()`);
    check(`clear plate at ${w}x${h} shows the final three drawings without clipping`,
      roomyClear.snapshots === 3 && roomyClear.ledgerVisible
      && roomyClear.cell !== '' && roomyClear.noClipping
      && roomyClear.footVisible && roomyClear.scoreVisible, roomyClear);
    if (w === 1440) {
      const roomyShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(SHOT.replace(/\.png$/, '-l8-roomy.png'), Buffer.from(roomyShot.data, 'base64'));
    }
  }

  // The 500px-tall viewport leaves the solved rail only ~89px. The compact
  // plate used to stack four rows into 71px and clip "下一关" behind
  // overflow:hidden. Assert the real geometry, not just the mode label.
  await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 500, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const tinyClear = await evaluate(`(() => {
    const c = document.querySelector('#clear-card');
    const card = c.getBoundingClientRect();
    const foot = document.querySelector('.clear-foot').getBoundingClientRect();
    const par = document.querySelector('#clear-par').getBoundingClientRect();
    const summary = document.querySelector('#clear-summary').getBoundingClientRect();
    return {
      mode: document.querySelector('#rail-note').dataset.mode,
      fit: c.dataset.fit || '',
      rail: Math.round(document.querySelector('#rail-note').clientHeight),
      scroll: c.scrollHeight, client: c.clientHeight,
      noClipping: c.scrollHeight <= c.clientHeight + 2,
      footVisible: foot.height > 0 && foot.bottom <= card.bottom + 2,
      parVisible: par.height > 0 && par.bottom <= card.bottom + 2,
      scoreVisible: summary.height > 0 && summary.bottom <= card.bottom + 2,
      next: document.querySelector('#clear-next').textContent,
    };
  })()`);
  check('tiny-viewport clear plate keeps par, score and navigation on screen',
    tinyClear.noClipping && tinyClear.footVisible && tinyClear.parVisible
    && tinyClear.scoreVisible && tinyClear.next.includes('下一关'), tinyClear);
  const tinyShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(SHOT.replace(/\.png$/, '-l8-tiny.png'), Buffer.from(tinyShot.data, 'base64'));
  await send('Emulation.clearDeviceMetricsOverride');
  await sleep(400);

  await clickTab('09');
  playthrough.level09Start = await status();
  await phase([['F', 4, 0], ['S', 2, 0]]);
  await phase([['F', 4, 0], ['F', 6, 0], ['S', 2, 0], ['S', 5, 0]]);
  await phase([['F', 6, 0], ['F', 5, 0], ['S', 5, 0], ['S', 6, 0]]);
  await phase([['F', 5, 0], ['F', 2, 0], ['S', 6, 0], ['S', 4, 0]]);
  await phase([['F', 2, 0], ['F', 4, 0], ['S', 4, 0], ['S', 2, 0]]);
  playthrough.level09End = await status();
  check('level 09 solved in exactly five rewrites, returning to phase 1',
    playthrough.level09End.writes === '5' && playthrough.level09End.progress === '2 / 2'
    && playthrough.level09End.ending, playthrough.level09End);
  const l9Clear = await evaluate(`({
    best: document.querySelector('#best').textContent,
    next: document.querySelector('#clear-next').textContent,
    tabs: [...document.querySelectorAll('.menu-level')].map((b) => b.dataset.level).join(','),
  })`);
  check('nine levels are discoverable and the last one ends the sequence',
    l9Clear.best.includes('最优 5') && l9Clear.tabs === '01,02,03,04,05,06,07,08,09'
    && l9Clear.next.includes('9 关已完成'), l9Clear);
  const shot6 = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(SHOT.replace(/\.png$/, '-l9.png'), Buffer.from(shot6.data, 'base64'));

  // A suboptimal solve must be labelled as such: one harmless extra rewrite
  // on level 05 before its three-step solution => 4 writes vs optimal 3.
  await clickTab('05');
  await phase([['S', 3, 0]]);
  await phase([['S', 3, 0], ['F', 3, 0]]);
  await phase([['F', 3, 0], ['S', 3, 0]]);
  await phase([['S', 3, 0], ['F', 3, 0]]);
  const overPar = await evaluate(`(() => ({
    writes: document.querySelector('#writes').textContent,
    over: document.querySelector('#writes').classList.contains('over-par'),
    par: document.querySelector('#clear-par').textContent,
    parFlag: document.querySelector('#clear-par').dataset.par,
    ending: document.querySelector('#ending').classList.contains('show'),
  }))()`);
  check('a suboptimal clear is visibly flagged, giving a reason to retry',
    overPar.writes === '4' && overPar.over && overPar.ending
    && overPar.par.includes('距最优') && overPar.parFlag === 'over', overPar);

  // A level switch pressed DURING a walking animation must be queued by the
  // engine, not applied mid-flight. Otherwise "settled" renders the OLD
  // complete state and flashes the previous level's clear plate.
  await clickTab('01');
  await clickPixel('F', 1, 0);
  await evaluate(`document.querySelector('#commit').click()`);
  await sleep(120); // walking should still be in progress
  await evaluate(`document.querySelector('.menu-level[data-level="02"]').click()`);
  const duringAnim = await evaluate(`({
    level: document.querySelector('#level-title').textContent.slice(0, 2),
    anim: document.querySelector('#anim-status')?.dataset.phase || '',
  })`);
  await sleep(1500);
  const afterAnim = await evaluate(`({
    level: document.querySelector('#level-title').textContent.slice(0, 2),
    ending: document.querySelector('#ending')?.classList.contains('show') || false,
    clearVisible: getComputedStyle(document.querySelector('#clear-card')).display !== 'none',
    writes: document.querySelector('#writes').textContent,
  })`);
  check('level switch during animation is deferred until the scene settles',
    duringAnim.level === '01' && afterAnim.level === '02', { duringAnim, afterAnim });
  check('queued switch never flashes the previous level clearance',
    !afterAnim.ending && afterAnim.writes === '0', afterAnim);

  // Layout regression: level 04 combines three residents and three square drawings.
  // All three views must stay on one screen at every supported viewport.
  await clickTab('04');
  const layoutProbe = `(() => {
    const s = document.querySelector('.sidebar-scroll');
    const views = document.querySelector('#views');
    const sr = s.getBoundingClientRect();
    const panels = [...document.querySelectorAll('#views .view-panel')];
    const px = document.querySelector('.pixel');
    const b = document.querySelector('#commit').getBoundingClientRect();
    return {
      w: innerWidth, h: innerHeight,
      visiblePanels: panels.filter((p) => { const r = p.getBoundingClientRect(); return r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1; }).length,
      overflowY: s.scrollHeight - s.clientHeight,
      overflowX: views.scrollWidth - views.clientWidth,
      cell: px ? Math.round(px.getBoundingClientRect().width) : 0,
      layoutClass: views.className,
      commitOnScreen: b.top >= 0 && b.bottom <= innerHeight,
      railH: Math.round(document.querySelector('#rail-note').getBoundingClientRect().height),
      railRatio: +(document.querySelector('#rail-note').getBoundingClientRect().height / s.clientHeight).toFixed(2),
      railAboveDock: document.querySelector('#rail-note').getBoundingClientRect().bottom <= document.querySelector('.dock').getBoundingClientRect().top + 1,
      cameraAspect: +(document.querySelector('#world-area').dataset.cameraAspect || 0),
    };
  })()`;
  const layoutReport = [];
  // 1280x720 / 1280x600 are the two viewports the SDK verifier checks for HUD
  // overlap; 2560x1080 is the ultra-wide case that used to keep a 16/9 camera.
  for (const [w, h] of [[1440, 900], [1280, 800], [1280, 720], [1280, 600], [1024, 768], [900, 640], [800, 500], [2560, 1080]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(450);
    layoutReport.push(await evaluate(layoutProbe));
  }
  for (const r of layoutReport) {
    check(`level 04 three views fit at ${r.w}x${r.h}`,
      r.visiblePanels === 3 && r.overflowY <= 2 && r.overflowX <= 2, r);
    check(`commit reachable at ${r.w}x${r.h}`, r.commitOnScreen, r);
    check(`rail plate never overlaps dock at ${r.w}x${r.h}`, r.railAboveDock, r);
    check(`camera projection matches viewport aspect at ${r.w}x${r.h}`,
      Math.abs(r.cameraAspect - r.w / r.h) < 0.02, r);
  }
  // DPR=2 must not change the aspect (canvas width and height scale together).
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 2, mobile: false });
  await sleep(450);
  const dpr2 = await evaluate(layoutProbe);
  check('DPR 2 keeps three views and the correct projection aspect',
    dpr2.visiblePanels === 3 && Math.abs(dpr2.cameraAspect - 1280 / 720) < 0.02, dpr2);
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(300);

  // --- Rule plate: difficulty must ADD rules, never hide them --------------
  // The old tight/collapsed downgrade deleted the legend, the goal and finally
  // the whole plate on L04/L05 (7x7 drawings ate the rail). Assert the inverse:
  // every level/viewport keeps formula + legend + goal visible, later levels
  // carry MORE rules, and the micro chip always opens the full sheet.
  const ruleProbe = `(() => {
    const q = (s) => document.querySelector(s);
    const n = q('#rail-note'), s = q('.sidebar-scroll'), d = q('.dock');
    const nr = n.getBoundingClientRect(), sr = s.getBoundingClientRect();
    const vis = (sel) => { const e = q(sel); if (!e) return false;
      const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && e.getClientRects().length > 0
        && r.height > 0 && r.width > 0 && r.top >= nr.top - 1 && r.bottom <= nr.bottom + 1; };
    const panels = [...document.querySelectorAll('#views .view-panel')];
    return {
      w: innerWidth, h: innerHeight, level: q('#level-title').textContent.slice(0, 2),
      density: n.dataset.density, mode: n.dataset.mode, railH: Math.round(nr.height),
      inlineFormula: vis('#rail-note .formula'), inlineLegend: vis('#rail-note .legend'),
      inlineGoal: vis('#rail-note .rule-goal'), inlineHeadline: vis('#rail-note .rule-headline'),
      inlinePoints: vis('#rail-note .rule-points'), chip: vis('#rule-chip'),
      collapsedClass: n.classList.contains('collapsed') || n.classList.contains('tight'),
      points: document.querySelectorAll('#detail-points li').length,
      badge: q('#rule-badge').textContent, toggle: q('#rule-toggle').textContent,
      chipText: q('#rule-chip').innerText.replace(/\\s+/g, ' ').trim(),
      legendCount: document.querySelectorAll('#rail-note .legend span').length,
      formulaFont: parseFloat(getComputedStyle(q('#rail-note .formula')).fontSize),
      ruleCardFits: (() => { const c = q('#rail-note .rule').getBoundingClientRect();
        return c.height <= nr.height + 2; })(),
      visiblePanels: panels.filter((p) => { const r = p.getBoundingClientRect(); return r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1; }).length,
      overflowY: s.scrollHeight - s.clientHeight,
      overflowX: q('#views').scrollWidth - q('#views').clientWidth,
      dockH: Math.round(d.getBoundingClientRect().height),
      railAboveDock: nr.bottom <= d.getBoundingClientRect().top + 1,
      visibleIndex: document.querySelectorAll('#sidebar .menu-level').length,
      levelSelect: q('#level-select').getBoundingClientRect().width > 0,
      preludeH: Math.round(q('.prelude').getBoundingClientRect().height),
      phaseHint: (() => {
        const c = q('#phase-hint');
        if (!c) return null;
        const cr = c.getBoundingClientRect();
        const overlaps = [...document.querySelectorAll('#views .pixel')].some((p) => {
          const pr = p.getBoundingClientRect();
          return cr.left < pr.right - 1 && cr.right > pr.left + 1
            && cr.top < pr.bottom - 1 && cr.bottom > pr.top + 1;
        });
        return {
          visible: getComputedStyle(c).display !== 'none' && cr.width > 0 && cr.height > 0,
          w: Math.round(cr.width), h: Math.round(cr.height), overlaps,
          noClipping: c.scrollHeight <= c.clientHeight + 2,
          rows: c.querySelectorAll('.phase-row').length,
          text: c.innerText.replace(/\\s+/g, ' ').trim(),
        };
      })(),
      inboard: (() => {
        const c = q('#rule-inboard');
        if (!c) return null;
        const cr = c.getBoundingClientRect(), cs = getComputedStyle(c);
        const overlaps = [...document.querySelectorAll('#views .pixel')].some((p) => {
          const pr = p.getBoundingClientRect();
          return cr.left < pr.right - 1 && cr.right > pr.left + 1
            && cr.top < pr.bottom - 1 && cr.bottom > pr.top + 1;
        });
        return {
          visible: cs.display !== 'none' && cr.width > 0 && cr.height > 0,
          w: Math.round(cr.width), h: Math.round(cr.height), overlaps,
          noClipping: c.scrollHeight <= c.clientHeight + 2,
          formula: (c.querySelector('.micro-formula') || {}).textContent || '',
          goal: (c.querySelector('.micro-goal') || {}).textContent || '',
          point: (c.querySelector('.micro-point') || {}).textContent || '',
          legend: c.querySelectorAll('.micro-legend span').length,
          more: !!c.querySelector('.micro-more'),
        };
      })(),
    };
  })()`;
  // One rule-plate point per explicit LevelData.mechanics tag; the count is
  // also pinned core-side in phases.test.ts so neither realm can drift.
  const expectedPoints = {
    '01': 1, '02': 2, '03': 3, '04': 3, '05': 4, '06': 4, '07': 4, '08': 6, '09': 7,
  };
  const ruleReport = [];
  for (const [w, h] of [[1440, 900], [1280, 800], [1024, 768], [900, 640], [800, 500]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(320);
    for (const id of ['01', '02', '03', '04', '05', '06', '07', '08', '09']) {
      await clickTab(id);
      const r = await evaluate(ruleProbe);
      ruleReport.push(r);
      const tag = `${r.w}x${r.h} L${id}`;
      check(`rules intact at ${tag}`,
        !r.collapsedClass && r.mode === 'rule' && r.legendCount === 4 && r.ruleCardFits
        && (r.density === 'micro'
          ? r.inboard ? !r.chip && r.inboard.visible && r.inboard.formula.includes('V = F')
            && r.inboard.legend === 4 && r.inboard.goal.includes('居民')
            : r.chip || (r.railH < 30 && r.toggle.includes('规则'))
          : r.inlineFormula && r.inlineLegend && r.inlineGoal), r);
      // The toggle advertises exactly the rules this page adds on top of the
      // invariant, so the count and the label can never drift apart.
      const extra = expectedPoints[id] - 1;
      check(`rules escalate with difficulty at ${tag}`,
        r.points === expectedPoints[id]
        && (extra > 0 ? r.toggle.includes(`+${extra}`) : !r.toggle.includes('+')), r);
      check(`rule plate never steals the drawings at ${tag}`,
        r.visiblePanels === 3 && r.overflowY <= 2 && r.overflowX <= 2
        && r.railAboveDock && r.dockH <= 120, r);
      check(`the full index stays out of the editor at ${tag}`,
        r.visibleIndex === 0 && r.levelSelect && r.preludeH <= (r.h <= 700 ? 90 : 170), r);
      // The two hardest levels must show their signature mechanic inline on
      // normal desktop viewports, not just in the detail sheet.
      if ((w === 1440 || w === 1280) && (id === '04' || id === '05')) {
        check(`L${id} signature rule visible inline at ${tag}`,
          (r.inlineHeadline || r.inlinePoints) && r.railH >= 86, r);
        // A wide rail must now hold the WHOLE teaching card, including the
        // point list, instead of a clipped compact plate.
        check(`L${id} full rule card fits at ${tag}`,
          r.density === 'full' && r.inlinePoints && r.railH >= 250
          && r.ruleCardFits && r.formulaFont >= 12, r);
      }
      // The 8-gate levels must also fit their whole teaching card at desktop,
      // even though they carry 6 and 7 rule points.
      if (w === 1440 && (id === '08' || id === '09')) {
        check(`L${id} full rule card fits at ${tag}`,
          r.density === 'full' && r.inlinePoints && r.railH >= 250
          && r.ruleCardFits && r.formulaFont >= 12, r);
      }
      // In a tiny rail the T sheet leaves a real blank rectangle; the derived
      // phase reference must fill it without clipping or covering any pixel.
      if (w === 800 && (id === '08' || id === '09')) {
        check(`phase reference fills the blank T sheet at ${tag}`,
          !!r.phaseHint && r.phaseHint.visible && r.phaseHint.rows === 4
          && r.phaseHint.w >= 128 && r.phaseHint.h >= 112
          && r.phaseHint.noClipping && !r.phaseHint.overlaps
          && r.phaseHint.text.includes('PHASE'), r);
      }
    }
  }
  // The rules occupy the open fourth slot without a duplicate dock action.
  const micro = ruleReport.find((r) => r.density === 'micro' && r.inboard);
  check('a micro rail shows a real rule card without covering any pixel',
    !!micro && !!micro.inboard && micro.inboard.visible
    && micro.inboard.w >= 118 && micro.inboard.h >= 100 && !micro.inboard.overlaps
    && micro.inboard.noClipping && micro.inboard.legend === 4 && micro.inboard.more
    && micro.inboard.point.includes('居民') && !micro.chip, micro);
  // Rules must be generated from the explicit LevelData.mechanics tags, not
  // from numeric thresholds that would mislabel a future level.
  const mechanicText = {};
  for (const id of ['01', '02', '03', '04', '05', '06', '07', '08', '09']) {
    await clickTab(id);
    mechanicText[id] = await evaluate(
      `[...document.querySelectorAll('#detail-points li')].map((li) => li.textContent).join(' | ')`,
    );
  }
  check('rule text matches each level mechanic tag',
    mechanicText['01'].includes('任一图纸')
    && mechanicText['02'].includes('保护空间')
    && mechanicText['03'].includes('多位居民') && mechanicText['04'].includes('多位居民')
    && mechanicText['05'].includes('检查点') && mechanicText['05'].includes('时间')
    && mechanicText['06'].includes('相位一次只亮一组')
    && mechanicText['09'].includes('绕回原点'), mechanicText);

  // The phase mechanic is new at L06 (whose intro names it) and pays off at
  // L08: teach it on entry, and make the phase table reachable from the rule
  // plate even at FULL density, where no inboard card can fit.
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(320);
  await clickTab('08');
  const l08Intro = await evaluate(`(() => {
    const g = document.querySelector('#guide');
    return { hidden: g.hidden, text: g.textContent || '',
      density: document.querySelector('#rail-note').dataset.density };
  })()`);
  check('L08 teaches its phase mechanic on entry',
    !l08Intro.hidden && l08Intro.text.includes('相位')
    && l08Intro.text.includes('幽灵方块'), l08Intro);
  await evaluate(`document.querySelector('#rule-toggle').click()`);
  await sleep(160);
  const phaseSheet = await evaluate(`(() => {
    const d = document.querySelector('#phase-detail');
    d.open = true;
    const rows = [...d.querySelectorAll('.phase-row')].map((r) => r.textContent);
    const sheet = document.querySelector('#rule-detail');
    return { hidden: d.hidden, open: d.open, rows, sheetVisible: !sheet.hidden,
      sheetFits: sheet.scrollHeight <= sheet.clientHeight + 2 };
  })()`);
  check('the phase table is reachable from the rule plate at full density',
    !phaseSheet.hidden && phaseSheet.open && phaseSheet.sheetVisible
    && phaseSheet.sheetFits && phaseSheet.rows.length === 4
    && phaseSheet.rows.every((r) => r.includes('F(') && r.includes('S(')), phaseSheet);
  await evaluate(`document.querySelector('#rule-detail-close').click()`);

  await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 500, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  await clickTab('04');
  await evaluate(`document.querySelector('#rule-toggle').click()`);
  await sleep(200);
  const sheet = await evaluate(`(() => {
    const d = document.querySelector('#rule-detail'), q = (s) => document.querySelector(s);
    const r = d.getBoundingClientRect(), dock = q('.dock').getBoundingClientRect();
    return { hidden: d.hidden, onScreen: !d.hidden && r.top >= 0 && r.bottom <= innerHeight,
      aboveDock: r.bottom <= dock.top + 1, noClipping: d.scrollHeight <= d.clientHeight + 2,
      formula: q('.detail-formula').textContent, goal: q('#detail-goal').textContent,
      legend: document.querySelectorAll('.detail-legend span').length,
      points: [...document.querySelectorAll('#detail-points li')].map((li) => li.textContent),
      badge: q('#detail-badge').textContent,
      expanded: q('#rule-toggle').getAttribute('aria-expanded') };
  })()`);
  check('micro header opens the full rule sheet',
    !sheet.hidden && sheet.onScreen && sheet.aboveDock && sheet.noClipping
    && sheet.formula.includes('S(z,y)') && sheet.goal.includes('居民抵达终点')
    && sheet.legend === 4 && sheet.points.length === 3
    && sheet.badge.includes('新增 2 条规则') && sheet.expanded === 'true', sheet);
  await evaluate(`document.querySelector('#rule-detail-close').click()`);
  const sheetClosed = await evaluate(`document.querySelector('#rule-detail').hidden`);
  check('rule sheet closes again', sheetClosed === true, sheetClosed);
  const inboardOpens = await evaluate(`(() => {
    const b = document.querySelector('#rule-inboard .micro-more');
    if (!b) return 'missing';
    b.click();
    return document.querySelector('#rule-detail').hidden === false;
  })()`);
  check('inboard rule card opens the full sheet too', inboardOpens === true, inboardOpens);
  await evaluate(`document.querySelector('#rule-detail-close').click()`);
  // L05's full sheet names its time-order mechanic, which the old downgrade
  // hid entirely on the largest level.
  await clickTab('05');
  await evaluate(`document.querySelector('#rule-toggle').click()`);
  const sheet4 = await evaluate(`[...document.querySelectorAll('#detail-points li')].map((li) => li.textContent).join(' | ')`);
  check('L05 sheet spells out checkpoints and rewrites',
    sheet4.includes('检查点') && sheet4.includes('时间'), sheet4);
  await evaluate(`document.querySelector('#rule-detail-close').click()`);

  // --- Animation acceptance --------------------------------------------
  const allAnimSamples = animationSamples.flatMap((s) => s.samples);
  const rebuildSeen = allAnimSamples.some((s) =>
    !s.hidden && s.phase === 'rebuild' && s.text.includes('世界重构'));
  const walkingSeen = allAnimSamples.some((s) =>
    !s.hidden && s.phase === 'walking' && s.text.includes('居民'));
  const distinctPositions = [...new Set(allAnimSamples.map((s) => s.pos).filter(Boolean))];
  const settledSeen = allAnimSamples.some((s) => s.hidden && s.phase === 'settled');
  check('world reconstruction animation is visible', rebuildSeen,
    allAnimSamples.filter((s) => !s.hidden).slice(0, 4));
  check('resident walking animation is visible', walkingSeen,
    allAnimSamples.filter((s) => s.phase === 'walking').slice(0, 4));
  check('resident travels through intermediate world coordinates',
    distinctPositions.length >= 3, distinctPositions);
  check('HUD dots react while residents walk',
    allAnimSamples.some((s) => s.phase === 'walking' && s.walking),
    allAnimSamples.filter((s) => s.phase === 'walking').slice(0, 3));
  check('animation settles back to idle', settledSeen,
    allAnimSamples.slice(-3));
  const finalAnim = await evaluate(animProbe);
  check('no leftover animation overlay at the end',
    finalAnim.hidden && !finalAnim.walking, finalAnim);

  // --- Reduced motion (B3) -------------------------------------------------
  // Reload with the OS preference emulated: the UI must opt the ENGINE realm
  // out of rebuild/walk interpolation, not just disable the CSS keyframes.
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await send('Page.navigate', { url: GAME_TELEMETRY });
  for (let i = 0; i < 60; i += 1) {
    await sleep(400);
    if (await evaluate(`!!document.querySelector('.undrawn-ui')`).catch(() => false)) break;
  }
  await sleep(500);
  const rm = await evaluate(`(() => {
    const pulse = document.querySelector('.anim-pulse');
    const sent = window.__undrawnSent || [];
    return {
      ready: !!document.querySelector('.undrawn-ui'),
      animationDuration: getComputedStyle(pulse).animationDuration,
      reducedMotionOptIn: sent.some((m) => m.kind === 'ready' && m.reducedMotion === true),
    };
  })()`);
  check('reduced motion kills CSS animation and opts the engine out',
    rm.ready && parseFloat(rm.animationDuration) <= 0.01 && rm.reducedMotionOptIn, rm);
  await evaluate(`document.querySelector('.pixel[data-view="F"][data-a="1"][data-b="0"]').click()`);
  await sleep(140);
  await evaluate(`document.querySelector('#commit').click()`);
  await sleep(240);
  const rmCommit = await evaluate(`({
    writes: document.querySelector('#writes').textContent,
    animHidden: document.querySelector('#anim-status').hidden,
    nextPrimary: document.querySelector('#next').classList.contains('primary'),
  })`);
  check('reduced motion commits settle immediately without a walking overlay',
    rmCommit.writes === '1' && rmCommit.animHidden && rmCommit.nextPrimary, rmCommit);
  await send('Emulation.setEmulatedMedia', { features: [] });

  // --- #44 + B4: menu, incremental protocol, toast, transition, save, ending
  const b4 = {};
  const MENU_URL = GAME; // deliberately WITHOUT ?play=1: the opening must show
  const reloadMenu = async () => {
    await send('Page.navigate', { url: MENU_URL });
    for (let i = 0; i < 60; i += 1) {
      await sleep(400);
      if (await evaluate(`!!document.querySelector('#menu')`).catch(() => false)) break;
    }
    await sleep(1400);
  };
  await evaluate(`localStorage.removeItem('undrawn.save.v1')`);
  await reloadMenu();
  b4.menu = await evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    return {
      visible: !q('#menu').hidden,
      intro: q('.undrawn-ui').dataset.intro,
      continueDisabled: q('#menu-continue').disabled,
      levelCount: q('#menu-level-list').querySelectorAll('.menu-level').length,
      endingHidden: q('#menu-ending').hidden,
      staticFrames: Number(q('#world-area').dataset.staticFrames || 0),
      inkVar: getComputedStyle(q('.undrawn-ui')).getPropertyValue('--u-ink').trim(),
      toastIsOverlay: getComputedStyle(q('#message')).position === 'absolute',
      seal: getComputedStyle(q('.menu-card'), '::after').content,
      insetFrame: getComputedStyle(q('.menu-card'), '::before').borderTopWidth,
      curtainPaper: getComputedStyle(q('#menu')).backgroundImage,
      formulaRule: getComputedStyle(q('.menu-formula')).boxShadow,
    };
  })()`);
  check('fresh visit opens the menu with nine real level entries',
    b4.menu.visible && b4.menu.intro === 'menu' && b4.menu.continueDisabled
    && b4.menu.levelCount === 9 && b4.menu.endingHidden, b4.menu);
  check('static level data ships exactly once per level load',
    b4.menu.staticFrames === 1, b4.menu);
  check('palette is variable-driven and the status line is a floating toast',
    !!b4.menu.inkVar && b4.menu.toastIsOverlay, b4.menu);
  check('the title page has a seal, an inset frame, blueprint paper and a gold formula rule',
    b4.menu.seal.includes('未') && b4.menu.insetFrame === '1px'
    && /repeating-linear-gradient/.test(b4.menu.curtainPaper)
    && /inset/.test(b4.menu.formulaRule), b4.menu);

  await evaluate(`document.querySelector('#menu-start').click()`);
  await sleep(1000);
  b4.started = await evaluate(`(() => ({
    hidden: document.querySelector('#menu').hidden,
    level: document.querySelector('#level-title').textContent,
    save: JSON.parse(localStorage.getItem('undrawn.save.v1') || 'null'),
  }))()`);
  check('start button enters L01 and persists a started save',
    b4.started.hidden && b4.started.save?.started === true
    && b4.started.save?.levelId === '01', b4.started);

  await evaluate(`(() => {
    const p = document.querySelector('.pixel.editable');
    p.dispatchEvent(new MouseEvent('mouseenter'));
    p.dispatchEvent(new MouseEvent('mouseleave'));
    p.click();
  })()`);
  await sleep(300);
  b4.incremental = await evaluate(`(() => {
    const sent = window.__undrawnSent || [];
    return {
      staticFrames: Number(document.querySelector('#world-area').dataset.staticFrames || 0),
      hoverEnds: sent.filter((m) => m.kind === 'hoverEnd').length,
      fakeHoverLeaves: sent.filter((m) => m.kind === 'hover' && m.view === null).length,
    };
  })()`);
  check('clicks do not re-send static data and hoverEnd needs no fake coordinates',
    b4.incremental.staticFrames === 1 && b4.incremental.hoverEnds >= 1
    && b4.incremental.fakeHoverLeaves === 0, b4.incremental);

  await evaluate(`document.querySelector('#reset').click()`);
  await sleep(180);
  const toastShown = await evaluate(`({
    show: document.querySelector('#message').classList.contains('show'),
    text: document.querySelector('#message').textContent,
  })`);
  await sleep(2600);
  const toastHidden = await evaluate(`({
    show: document.querySelector('#message').classList.contains('show'),
    text: document.querySelector('#message').textContent,
  })`);
  b4.toast = { toastShown, toastHidden };
  check('engine message is a one-shot toast that keeps its text in the DOM',
    toastShown.show && !!toastShown.text && !toastHidden.show && !!toastHidden.text, b4.toast);

  await reloadMenu();
  await evaluate(`(() => {
    window.__undrawnTransitions = 0;
    const t = document.querySelector('#transition');
    new MutationObserver(() => {
      if (t.classList.contains('show')) window.__undrawnTransitions += 1;
    }).observe(t, { attributes: true, attributeFilter: ['class'] });
    document.querySelector('#menu-show-campaign').click();
  })()`);
  const levelListOpen = await evaluate(`document.querySelector('#menu-level-list').getClientRects().length > 0`);
  // The turn must start on the CLICK (the engine replies ~0.3s later), so the
  // light is sampled from the same task that presses the level.
  b4.turnLight = await evaluate(`(async () => {
    const el = document.querySelector('#transition');
    const raf = () => new Promise((r) => requestAnimationFrame(r));
    document.querySelector('.menu-level[data-level="03"]').click();
    const shownAtClick = el.classList.contains('show');
    const names = document.getAnimations().map((a) => a.animationName).filter((n) => /undrawn-page/.test(n));
    const animation = getComputedStyle(el, '::before').animationName;
    const samples = [];
    const t0 = performance.now();
    while (performance.now() - t0 < 620) {
      await raf();
      const cs = getComputedStyle(el, '::before');
      const m = /matrix\\(([^)]+)\\)/.exec(cs.transform);
      samples.push({
        opacity: Number(cs.opacity),
        ty: m ? Number(m[1].split(',')[5]) : null,
        // Once the turn ends the band parks back below the page; only the
        // frames while the light is actually running describe the climb.
        running: document.getAnimations().some((a) => a.animationName === 'undrawn-page-light'),
      });
    }
    return { shownAtClick, names, animation, samples };
  })()`);
  await sleep(1000);
  b4.picker = await evaluate(`(() => ({
    hidden: document.querySelector('#menu').hidden,
    level: document.querySelector('#level-title').textContent,
    save: JSON.parse(localStorage.getItem('undrawn.save.v1') || 'null'),
    transitions: window.__undrawnTransitions || 0,
  }))()`);
  check('level picker opens a real nine-level list', levelListOpen, levelListOpen);
  check('level change plays a transition and persists the chosen level',
    b4.picker.hidden && b4.picker.level.includes('03')
    && b4.picker.save?.levelId === '03' && b4.picker.transitions >= 1, b4.picker);
  {
    const tl = b4.turnLight;
    const live = tl.samples.filter((s) => s.running);
    const tys = live.map((s) => s.ty).filter((v) => v !== null);
    const peak = Math.max(...live.map((s) => s.opacity));
    const summary = {
      shownAtClick: tl.shownAtClick, animation: tl.animation, names: tl.names,
      frames: tys.length, firstTy: tys[0], lastTy: tys[tys.length - 1], peak,
    };
    check('the page turn starts on the click, not on the engine reply',
      tl.shownAtClick && tl.animation === 'undrawn-page-light', summary);
    check('the page-turn light climbs monotonically and leaves through the top',
      tys.length > 5 && tys.every((v, i) => i === 0 || v <= tys[i - 1])
      && tys[tys.length - 1] < 0 && peak > 0.8, summary);
    check('the veil fades its own paper and glows behind the light',
      tl.names.includes('undrawn-page-veil') && tl.names.includes('undrawn-page-glow'), summary);
  }
  await reloadMenu();
  b4.cont = await evaluate(`({
    disabled: document.querySelector('#menu-continue').disabled,
    label: document.querySelector('#menu-continue-label').textContent,
  })`);
  check('continue is enabled and names the saved level',
    !b4.cont.disabled && b4.cont.label.includes('03'), b4.cont);
  const contResumed = await (async () => {
    await evaluate(`document.querySelector('#menu-continue').click()`);
    await sleep(900);
    return evaluate(`document.querySelector('#level-title').textContent`);
  })();
  check('continue resumes the saved level', contResumed.includes('03'), contResumed);

  await reloadMenu();
  await evaluate(`(() => {
    document.querySelector('#menu-show-settings').click();
    const s = document.querySelector('#menu-sound');
    s.checked = false; s.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  b4.settings = await evaluate(`(() => {
    const ui = document.querySelector('.undrawn-ui');
    return {
      save: JSON.parse(localStorage.getItem('undrawn.save.v1') || 'null'),
      darkControl: !!document.querySelector('#menu-dark'),
      theme: ui.dataset.theme || '',
      ink: getComputedStyle(ui).getPropertyValue('--u-ink').trim(),
    };
  })()`);
  check('sound setting persists; dark stays a palette hook, not a broken toggle',
    b4.settings.save?.muted === true && !b4.settings.darkControl
    && b4.settings.theme === ''
    && b4.settings.ink.toLowerCase() === '#344354', b4.settings);

  await evaluate(`document.querySelector('#menu-reset').click()`);
  await sleep(700);
  b4.cleared = await evaluate(`({
    raw: localStorage.getItem('undrawn.save.v1'),
    continueDisabled: document.querySelector('#menu-continue').disabled,
    theme: document.querySelector('.undrawn-ui').dataset.theme || '',
  })`);
  check('clear save removes storage, disables continue and resets the theme',
    b4.cleared.raw === null && b4.cleared.continueDisabled
    && b4.cleared.theme === '', b4.cleared);

  // A fully cleared save is injected here (the real playthrough above already
  // proves recordClear is reachable); this checks the ending PRESENTATION. It
  // is written at the CURRENT version on purpose: a v1 save would be remapped
  // by the campaign-growth migration and could never mark all nine pages.
  const fullSave = {
    version: 3, levelId: '09',
    best: { '01': 1, '02': 1, '03': 1, '04': 2, '05': 3, '06': 2, '07': 3, '08': 4, '09': 5 },
    cleared: ['01', '02', '03', '04', '05', '06', '07', '08', '09'],
    muted: true, started: true,
  };
  await evaluate(`localStorage.setItem('undrawn.save.v1', ${JSON.stringify(JSON.stringify(fullSave))})`);
  await reloadMenu();
  await evaluate(`document.querySelector('#menu-show-campaign').click()`);
  b4.ending = await evaluate(`({
    entryVisible: !document.querySelector('#menu-ending').hidden,
    stats: document.querySelector('#menu-stats').textContent,
    clearedMarks: document.querySelectorAll('.menu-level.cleared').length,
  })`);
  check('a fully cleared save unlocks the ending and marks all nine levels',
    b4.ending.entryVisible && b4.ending.stats.includes('9 / 9')
    && b4.ending.clearedMarks === 9, b4.ending);
  await evaluate(`document.querySelector('#menu-ending').click()`);
  b4.endingPanel = await evaluate(`({
    visible: !document.querySelector('#ending-screen').hidden,
    stats: document.querySelector('#ending-stats').textContent,
  })`);
  check('ending curtain opens with the real best-write total',
    b4.endingPanel.visible && b4.endingPanel.stats.includes('22 次'), b4.endingPanel);
  await evaluate(`document.querySelector('#ending-close').click()`);
  check('ending curtain can be dismissed',
    await evaluate(`document.querySelector('#ending-screen').hidden`));

  // #44: phone-width viewport collapses the chip row into a named picker.
  await send('Emulation.setDeviceMetricsOverride', {
    width: 480, height: 820, deviceScaleFactor: 1, mobile: true,
  });
  await reloadMenu();
  b4.narrow = await evaluate(`(() => {
    const p = document.querySelector('#level-select');
    return {
      pickerVisible: getComputedStyle(p).display !== 'none',
      tiersHidden: !document.querySelector('#sidebar .menu-level'),
      label: document.querySelector('#level-title').textContent,
    };
  })()`);
  check('phone-width viewport shows the current level name and a separate selection entry',
    b4.narrow.pickerVisible && b4.narrow.tiersHidden
    && b4.narrow.label.includes('01'), b4.narrow);
  await send('Emulation.clearDeviceMetricsOverride');

  // Two switches inside one turn must RE-ARM the light instead of freezing it.
  // Runs after every save / ending assertion, because it moves the saved level.
  b4.rearm = await evaluate(`(async () => {
    const tabs = [...document.querySelectorAll('.menu-level')];
    const active = tabs.findIndex((b) => b.hasAttribute('aria-current'));
    const light = () => document.getAnimations().find((a) => a.animationName === 'undrawn-page-light');
    tabs[(active + 1) % tabs.length].click();
    const first = light();
    await new Promise((r) => setTimeout(r, 140));
    const firstTime = first ? first.currentTime : null;
    tabs[(active + 2) % tabs.length].click();
    await new Promise((r) => requestAnimationFrame(r));
    const second = light();
    return {
      firstTime, secondTime: second ? second.currentTime : null,
      shown: document.querySelector('#transition').classList.contains('show'),
    };
  })()`);
  check('a second switch inside one turn re-arms the light from the bottom',
    b4.rearm.firstTime > 100 && b4.rearm.secondTime !== null
    && b4.rearm.secondTime < 80 && b4.rearm.shown, b4.rearm);
  await sleep(1600);

  // The turn must vanish entirely under the OS reduced-motion preference: no
  // veil, no light, no keyframes left running. Plain URL, so `turn=0` is not
  // what is being measured here.
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await reloadMenu();
  b4.turnReduced = await evaluate(`(async () => {
    const el = document.querySelector('#transition');
    document.querySelector('#menu-start').click();
    await new Promise((r) => requestAnimationFrame(r));
    const afterStart = el.classList.contains('show');
    const tabs = [...document.querySelectorAll('.menu-level')];
    const active = tabs.findIndex((b) => b.hasAttribute('aria-current'));
    if (active >= 0) tabs[(active + 1) % tabs.length].click();
    await new Promise((r) => requestAnimationFrame(r));
    return {
      afterStart,
      afterTab: el.classList.contains('show'),
      running: document.getAnimations().filter((a) => /undrawn-page/.test(a.animationName || '')).length,
      visibility: getComputedStyle(el).visibility,
    };
  })()`);
  check('reduced motion removes the page turn entirely',
    !b4.turnReduced.afterStart && !b4.turnReduced.afterTab
    && b4.turnReduced.running === 0 && b4.turnReduced.visibility === 'hidden',
    b4.turnReduced);
  await send('Emulation.setEmulatedMedia', { features: [] });
  await send('Emulation.clearDeviceMetricsOverride');

  // --- Detail geometry: one spacing scale, disjoint bottom lanes, a narrow
  //     rail that never clips, and a content-height rule popover ------------
  const detail = {};
  await send('Page.navigate', { url: GAME_TELEMETRY });
  for (let i = 0; i < 60; i += 1) {
    await sleep(400);
    if (await evaluate(`!!document.querySelector('.undrawn-ui')`).catch(() => false)) break;
  }
  // A real draft + reset produces an engine message, so the toast has text and
  // a measurable box rather than being collapsed by :empty.
  await evaluate(`(() => {
    const p = document.querySelector('.pixel.editable');
    if (p) p.click();
    document.querySelector('#reset').click();
  })()`);
  await sleep(300);
  const probeDetail = `(() => {
    const q = (s) => document.querySelector(s);
    const r = (n) => { const b = n.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, w: b.width, h: b.height }; };
    const info = q('.world-info'), toast = q('#message');
    const rail = q('#rail-note'), rule = q('.rail-note .rule');
    const infoHidden = getComputedStyle(info).display === 'none';
    const toastEmpty = !toast.textContent;
    const style = getComputedStyle(q('.undrawn-ui'));
    return {
      spacing: ['--u-sp-1','--u-sp-2','--u-sp-3','--u-sp-4','--u-sp-5']
        .map((v) => style.getPropertyValue(v).trim()),
      worldW: r(q('#world-area')).w,
      lanesClear: infoHidden || toastEmpty || r(info).right < r(toast).left,
      laneGap: infoHidden || toastEmpty ? null : Math.round(r(toast).left - r(info).right),
      buttons: [...q('.controls').querySelectorAll('button')]
        .map((b) => ({ text: b.textContent, overflow: b.scrollWidth - b.clientWidth })),
      ruleOverflow: rule.scrollHeight - rule.clientHeight,
      ruleInsideRail: r(rule).bottom <= r(rail).bottom + 1,
      viewsOverflow: q('#views').scrollWidth - q('#views').clientWidth,
      focusedPanels: document.querySelectorAll('#views .view-panel:not([hidden])').length,
      mobileTabs: getComputedStyle(q('#mobile-view-tabs')).display,
      editableCell: (() => { const p = q('#views .view-panel:not([hidden]) .pixel.editable'); return p ? Math.round(p.getBoundingClientRect().width) : 0; })(),
      worldH: Math.round(r(q('#world-area')).h),
      titleDisplay: getComputedStyle(q('#level-title')).display,
      viewNameDisplay: getComputedStyle(q('#views .view-panel:not([hidden]) .view-name')).display,
      sidebarRadius: parseFloat(getComputedStyle(q('#sidebar')).borderTopLeftRadius),
      sidebarShadow: getComputedStyle(q('#sidebar')).boxShadow,
      dockPaddingBottom: parseFloat(getComputedStyle(q('.dock')).paddingBottom),
      viewportFit: document.querySelector('meta[name="viewport"]')?.content.includes('viewport-fit=cover'),
      lastRowBorder: getComputedStyle(q('.status .status-row:last-child')).borderBottomWidth,
      caption: (() => {
        const c = getComputedStyle(q('.view-sub'));
        return { overflow: c.overflowX, ellipsis: c.textOverflow };
      })(),
      polish: {
        paper: getComputedStyle(q('#sidebar')).backgroundImage,
        viewfinder: getComputedStyle(q('#world-area'), '::after').backgroundImage,
        vignette: getComputedStyle(q('#world-area'), '::before').backgroundImage,
        serif: getComputedStyle(q('.brand-en')).fontFamily,
        easing: getComputedStyle(q('#commit')).transitionDuration,
        sealDisplay: getComputedStyle(q('.menu-card'), '::after').display,
        cardShadow: getComputedStyle(q('.rail-note .rule')).boxShadow,
        fibres: getComputedStyle(q('#sidebar')).backgroundImage,
        rulerLayers: (getComputedStyle(q('#world-area'), '::after').backgroundImage
          .match(/repeating-linear-gradient/g) || []).length,
        ink: (() => {
          const p = q('.pixel.on') || q('.pixel.fixed-on');
          return p ? getComputedStyle(p).backgroundImage : '';
        })(),
        numerals: getComputedStyle(q('.status-row')).fontVariantNumeric,
        scrollbar: getComputedStyle(q('.sidebar-scroll')).scrollbarWidth,
        tick: getComputedStyle(q('.undrawn-ui')).getPropertyValue('--u-tick').trim(),
      },
    };
  })()`;
  for (const [name, width, height] of [
    ['wide', 1440, 900], ['desktop', 1200, 760], ['short', 800, 500], ['phone', 480, 820],
  ]) {
    await send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: width < 600,
    });
    await sleep(650);
    detail[name] = await evaluate(probeDetail);
  }
  check('one 4px spacing scale is defined at every viewport',
    Object.values(detail).every((d) => d.spacing.join(',') === '4px,8px,12px,16px,24px'),
    Object.fromEntries(Object.entries(detail).map(([k, d]) => [k, d.spacing])));
  check('the toast owns a separate bottom-right lane at every viewport',
    Object.values(detail).every((d) => d.lanesClear),
    Object.fromEntries(Object.entries(detail).map(([k, d]) => [k, { clear: d.lanesClear, gap: d.laneGap }])));
  check('no dock label is clipped at any viewport',
    Object.values(detail).every((d) => d.buttons.every((b) => b.overflow <= 1)),
    Object.fromEntries(Object.entries(detail).map(([k, d]) => [k, d.buttons])));
  check('the rule plate never overflows its rail at any viewport',
    Object.values(detail).every((d) => d.ruleOverflow <= 1 && d.ruleInsideRail),
    Object.fromEntries(Object.entries(detail).map(([k, d]) => [k, { overflow: d.ruleOverflow, inside: d.ruleInsideRail }])));
  check('phone-width 3D preview keeps a visible area',
    detail.phone.worldW >= 200 && detail.phone.worldH >= 180, { worldW: detail.phone.worldW, worldH: detail.phone.worldH });
  check('phone layout focuses one drawing with 44px editable targets',
    detail.phone.focusedPanels === 1 && detail.phone.mobileTabs !== 'none'
    && detail.phone.editableCell >= 44,
    { panels: detail.phone.focusedPanels, tabs: detail.phone.mobileTabs, cell: detail.phone.editableCell });
  check('phone hierarchy removes duplicate titles and gains a raised editor panel',
    detail.phone.titleDisplay === 'none' && detail.phone.viewNameDisplay === 'none'
    && detail.phone.sidebarRadius >= 16 && detail.phone.sidebarShadow !== 'none'
    && detail.phone.dockPaddingBottom >= 14 && detail.phone.viewportFit,
    { title: detail.phone.titleDisplay, view: detail.phone.viewNameDisplay,
      radius: detail.phone.sidebarRadius, shadow: detail.phone.sidebarShadow,
      dockPadding: detail.phone.dockPaddingBottom, viewportFit: detail.phone.viewportFit });
  check('desktop sidebar keeps a soft seam beside the 3D view',
    detail.desktop.sidebarShadow !== 'none', { shadow: detail.desktop.sidebarShadow });
  await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, bottom: 34, right: 0 } });
  await sleep(250);
  const safeAreaPadding = await evaluate(`parseFloat(getComputedStyle(document.querySelector('.dock')).paddingBottom)`);
  check('phone dock absorbs a 34px bottom safe-area inset',
    safeAreaPadding >= 47, { paddingBottom: safeAreaPadding });
  await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, bottom: 0, right: 0 } });
  check('the last status row has no dangling separator',
    Object.values(detail).every((d) => d.lastRowBorder === '0px'),
    Object.fromEntries(Object.entries(detail).map(([k, d]) => [k, d.lastRowBorder])));
  check('phone-width view captions truncate with an ellipsis, never a hard clip',
    detail.phone.caption.overflow === 'hidden' && detail.phone.caption.ellipsis === 'ellipsis',
    Object.fromEntries(Object.entries(detail).map(([k, d]) => [k, d.caption])));
  check('the view grid never overflows its rail at any viewport',
    Object.values(detail).every((d) => d.viewsOverflow <= 1),
    Object.fromEntries(Object.entries(detail).map(([k, d]) => [k, d.viewsOverflow])));
  check('blueprint paper, a vignette and four viewfinder corners survive every viewport',
    Object.values(detail).every((d) => /repeating-linear-gradient/.test(d.polish.paper)
      && /radial-gradient/.test(d.polish.vignette)
      && (d.polish.viewfinder.match(/linear-gradient/g) || []).length >= 8
      && d.polish.cardShadow.split('rgb').length >= 3),
    Object.fromEntries(Object.entries(detail).map(([k, d]) => [k, {
      paper: /repeating-linear-gradient/.test(d.polish.paper),
      vignette: /radial-gradient/.test(d.polish.vignette),
      corners: (d.polish.viewfinder.match(/linear-gradient/g) || []).length,
      shadowLayers: d.polish.cardShadow.split('rgb').length - 1,
    }])));
  check('the masthead uses the atlas serif stack and controls share one easing curve',
    Object.values(detail).every((d) => /Iowan|Palatino|Songti/.test(d.polish.serif)
      && parseFloat(d.polish.easing) > 0 && parseFloat(d.polish.easing) < 1),
    Object.fromEntries(Object.entries(detail).map(([k, d]) => [k, {
      serif: d.polish.serif, easing: d.polish.easing,
    }])));
  check('the title-page seal is shown on desktop and dropped at phone width',
    detail.desktop.polish.sealDisplay !== 'none' && detail.phone.polish.sealDisplay === 'none',
    { desktop: detail.desktop.polish.sealDisplay, phone: detail.phone.polish.sealDisplay });
  check('paper fibres, ink washes, rulers, tabular numerals and a brass scrollbar survive every viewport',
    Object.values(detail).every((d) => /33deg/.test(d.polish.fibres)
      && d.polish.rulerLayers >= 2
      && /linear-gradient/.test(d.polish.ink)
      && d.polish.numerals.includes('tabular-nums')
      && (d.polish.scrollbar === 'thin' || d.polish.scrollbar === '')),
    Object.fromEntries(Object.entries(detail).map(([k, d]) => [k, {
      fibres: /33deg/.test(d.polish.fibres), rulers: d.polish.rulerLayers,
      ink: /linear-gradient/.test(d.polish.ink), numerals: d.polish.numerals,
      scrollbar: d.polish.scrollbar,
    }])));
  check('phone width keeps the ruler layers but mutes the tick ink to transparent',
    detail.desktop.polish.tick !== detail.phone.polish.tick
      && detail.phone.polish.tick.endsWith('00'),
    { desktop: detail.desktop.polish.tick, phone: detail.phone.polish.tick });

  await send('Emulation.setDeviceMetricsOverride', {
    width: 1200, height: 760, deviceScaleFactor: 1, mobile: false,
  });
  await sleep(500);
  await evaluate(`document.querySelector('#rule-toggle').click()`);
  await sleep(250);
  detail.sheet = await evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    const b = q('#rule-detail').getBoundingClientRect();
    const foot = q('.detail-foot').getBoundingClientRect();
    const dock = q('.dock').getBoundingClientRect();
    return {
      open: !q('#rule-detail').hidden,
      height: Math.round(b.height),
      contentGap: Math.round(b.bottom - foot.bottom),
      clearOfDock: b.bottom <= dock.top,
      railHidden: getComputedStyle(q('#rail-note')).visibility === 'hidden',
      background: getComputedStyle(q('#rule-detail')).backgroundColor,
    };
  })()`);
  check('the full rule sheet hugs its content instead of stretching to the dock',
    detail.sheet.open && detail.sheet.contentGap < 40 && detail.sheet.clearOfDock, detail.sheet);
  check('opening the sheet hides the duplicated plate behind it',
    detail.sheet.railHidden && !/rgba/.test(detail.sheet.background), detail.sheet);
  await evaluate(`document.querySelector('#rule-detail-close').click()`);
  await send('Emulation.clearDeviceMetricsOverride');

  // --- Framing: the camera must fit the strip the rail leaves visible, and a
  // phone-width rail must never clip the rule card, the toast or a caption. ---
  const frameProbe = `(() => {
    const q = (s) => document.querySelector(s);
    const w = q('#world-area'), note = q('#rail-note'), card = q('.rule'), toast = q('#message');
    return {
      dist: Number(w.dataset.cameraDistance || 0),
      aspect: Number(w.dataset.cameraAspect || 0),
      strip: Math.round(w.getBoundingClientRect().width),
      density: note.dataset.density,
      cardClip: card ? card.scrollHeight - card.clientHeight : 0,
      cardInsidePlate: card
        ? Math.round(card.getBoundingClientRect().height) <= note.clientHeight + 1 : true,
      toastH: Math.round(toast.getBoundingClientRect().height),
      toastText: toast.textContent,
      captions: [...document.querySelectorAll('.view-panel')].map((p) => ({
        tight: p.dataset.tight || '',
        axis: p.querySelector('.view-axis')?.textContent || '',
        tone: p.querySelector('.view-tone')
          ? getComputedStyle(p.querySelector('.view-tone')).display : 'none',
      })),
    };
  })()`;
  const framing = {};
  await clickTab('04');
  await sleep(500);
  framing.wide = await evaluate(frameProbe);
  await send('Emulation.setDeviceMetricsOverride', { width: 480, height: 820, deviceScaleFactor: 1, mobile: true });
  await sleep(900);
  framing.phone = await evaluate(frameProbe);
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
  await sleep(900);
  await clickTab('01');
  await sleep(500);
  framing.mid = await evaluate(frameProbe);
  await send('Emulation.clearDeviceMetricsOverride');
  await sleep(400);
  await clickTab('04');
  await sleep(500);

  check('the phone camera keeps the full-width preview framed',
    framing.phone.dist > 0 && framing.phone.strip >= 470,
    { phoneDist: framing.phone.dist, phoneStrip: framing.phone.strip });
  check('the rule card is never clipped at phone width',
    framing.phone.cardClip <= 1 && framing.phone.cardInsidePlate,
    { density: framing.phone.density, clip: framing.phone.cardClip, inside: framing.phone.cardInsidePlate });
  check('the phone toast stays on one line',
    framing.phone.toastH > 0 && framing.phone.toastH <= 32 && !!framing.phone.toastText,
    { h: framing.phone.toastH, text: framing.phone.toastText });
  check('a narrow panel keeps its axis and drops only the colour name',
    framing.mid.captions.some((c) => c.tight === 'true' && c.axis.includes('S(') && c.tone === 'none')
      && framing.wide.captions.every((c) => c.tone !== 'none'),
    { mid: framing.mid.captions, wide: framing.wide.captions });

  // --- Incremental rendering, resize cost and real multi-touch zoom ---------
  await send('Performance.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 760, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const incremental = {};
  incremental.framesBefore = await evaluate(`Number(document.querySelector('#world-area').dataset.stateFrames || 0)`);
  await evaluate(`(() => {
    window.__resizePixel = document.querySelector('.pixel.editable');
    window.__resizeStructureKey = document.querySelector('#views').dataset.structureKey;
    window.__resizeGeometryChanged = false;
    window.__resizePixel.dispatchEvent(new MouseEvent('mouseenter'));
  })()`);
  await sleep(250);
  incremental.framesAfterHover = await evaluate(`Number(document.querySelector('#world-area').dataset.stateFrames || 0)`);
  for (const [width, height] of [[1024, 768], [800, 600], [1440, 900], [1200, 760]]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(180);
    await evaluate(`if (window.__resizeStructureKey !== document.querySelector('#views').dataset.structureKey) window.__resizeGeometryChanged = true`);
  }
  incremental.framesAfterResize = await evaluate(`Number(document.querySelector('#world-area').dataset.stateFrames || 0)`);
  incremental.samePixelNode = await evaluate(`window.__resizePixel === document.querySelector('.pixel.editable')`);
  incremental.geometryChangedDuringResize = await evaluate(`window.__resizeGeometryChanged`);
  incremental.resizeOverflow = await evaluate(`document.querySelector('#views').scrollWidth - document.querySelector('#views').clientWidth`);
  check('hover and continuous resize emit no full world snapshots',
    incremental.framesAfterHover === incremental.framesBefore
    && incremental.framesAfterResize === incremental.framesBefore,
    incremental);
  check('resize preserves structure when geometry is unchanged and never overflows',
    (incremental.geometryChangedDuringResize || incremental.samePixelNode) && incremental.resizeOverflow <= 1, incremental);

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(500);
  await evaluate(`window.__undrawnSent=[]`);
  const touchRect = await evaluate(`(() => { const r = document.querySelector('#world-area').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
    { x: touchRect.x - 30, y: touchRect.y, id: 1 }, { x: touchRect.x + 30, y: touchRect.y, id: 2 },
  ] });
  await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [
    { x: touchRect.x - 70, y: touchRect.y, id: 1 }, { x: touchRect.x + 70, y: touchRect.y, id: 2 },
  ] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(300);
  incremental.pinchZoomMessages = await evaluate(`window.__undrawnSent.filter((m) => m && m.kind === 'camera' && m.action === 'zoom').length`);
  check('a real two-finger pinch emits camera zoom', incremental.pinchZoomMessages > 0, incremental);
  const mobileShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(SHOT.replace(/\.png$/, '-mobile.png'), Buffer.from(mobileShot.data, 'base64'));
  const metricSnapshot = await send('Performance.getMetrics');
  incremental.metrics = Object.fromEntries(metricSnapshot.metrics.map((m) => [m.name, m.value]));
  check('performance metrics are available for the optimized path',
    Number.isFinite(incremental.metrics.LayoutDuration) && Number.isFinite(incremental.metrics.RecalcStyleDuration),
    incremental.metrics);

  const errors = collectErrors();
  check('no console or page errors', errors.length === 0, errors);
  const zoomNotReset = wheelMsgs.length > 0 && wheelMsgs.every((m) => m.action === 'zoom');
  check('wheel sends zoom, never reset', zoomNotReset, wheelMsgs);
  check('pixel click registered', clicked === true, clicked);

  const report = {
    dom,
    interaction: { clicked, previewText, before, duringL01, after, undone, resetWrites, conflictState, solvedBeat },
    wheel: { messages: wheelMsgs, zoomNotReset },
    pan: panMsgs,
    playthrough,
    residentDots,
    animation: { rebuildSeen, walkingSeen, distinctPositions, settledSeen, finalAnim, animationSamples },
    conflictLayout,
    conflictCard,
    solvedLayout,
    framing: { compact: dom.cameraDistance, large: largeLevelDistance },
    layoutReport,
    ruleReport,
    b4,
    detail,
    framing,
    incremental,
    errors,
    failures,
    screenshot: SHOT,
    conflictScreenshot: SHOT.replace(/\.png$/, '-conflict.png'),
    level5Screenshot: SHOT.replace(/\.png$/, '-l5.png'),
    mobileScreenshot: SHOT.replace(/\.png$/, '-mobile.png'),
  };
  console.log(JSON.stringify(report, null, 2));

  ws.close();
  if (!process.env.KEEP_TAB) {
    await fetch(`${CDP}/json/close/${tab.id}`).catch(() => {});
  }
  if (failures.length) {
    console.error(`CDP SMOKE FAILED (${failures.length}):\n- ${failures.join('\n- ')}`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error('CDP SMOKE FAILED:', e.message);
  process.exit(1);
});
