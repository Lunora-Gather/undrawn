// UNDRAWN acceptance playthrough.
// Run: pnpm exec forgeax project play scripts/playthrough.mjs --require-ui --json
//
// This is the OFFICIAL acceptance path (AGENTS.md "Before delivery"): one
// requirement per `play.step`, one named screenshot per requirement, and every
// assertion reads the engine's DEV-only read projection `undrawn.session`
// (registered in assets/undrawn/engine.pack.ts). All input is real browser
// input through the owner browser; the script never mutates game code or state.
//
// `scripts/cdp-smoke.mjs` is a supplementary deep regression against an
// externally started Chrome + preview; it is NOT an acceptance substitute.
import assert from 'node:assert/strict';

const READ = 'undrawn.session';

/** @param {import('@forgeax/engine/devkit').PlayContext} play */
export default async function playthrough(play) {
  const state = () => play.state(READ);
  const storedGame = () => play.page.evaluate(() => JSON.parse(localStorage.getItem('undrawn.save.v1') ?? '{}'));
  const pixel = (v, a, b) => `.pixel[data-view="${v}"][data-a="${a}"][data-b="${b}"]`;

  /** Real pointer input on a DOM control, with a normalized-coordinate fallback. */
  async function click(selector) {
    const page = play.page;
    if (!page) throw new Error('project play did not expose its owner browser page');
    if (typeof page.locator === 'function') {
      const loc = page.locator(selector).first();
      await loc.waitFor({ state: 'visible', timeout: 8_000 });
      await loc.click({ timeout: 8_000 });
      return;
    }
    const point = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [(r.left + r.width / 2) / innerWidth, (r.top + r.height / 2) / innerHeight];
    }, selector);
    assert(point, `control not found: ${selector}`);
    await play.mouse.click(point);
  }

  // A locator waits for enabled controls. Exercise disabled targets via a
  // physical pointer instead, and assert that no game action occurred.
  async function tryDisabled(selector) {
    const target = play.page.locator(selector).first();
    assert(await target.isDisabled());
    const box = await target.boundingBox();
    assert(box);
    await play.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }

  async function tool(selector) {
    await click('#more');
    await click(selector);
    if (selector === '#reset' && await play.page.locator('#progress-dialog').isVisible()) {
      assert.equal(await text('#progress-title'), '重置本关');
      assert.equal(await play.page.evaluate(() => document.activeElement.id), 'progress-cancel');
      await click('#progress-confirm');
    }
  }

  async function openMenuSection(section) {
    await click('#menu-open');
    await click(`#menu-show-${section}`);
  }

  const wait = (ms) => play.wait(ms);
  /** Poll the DOM until a predicate holds. A fixed sleep races the UI↔engine
   *  round trip: a hint is a postMessage answer rendered on arrival, and the
   *  hint button is disabled while a level switch animates, so clicking it too
   *  early is a click on a disabled control. */
  async function waitForDom(fn, timeoutMs = 6_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await play.page.evaluate(fn)) return;
      if (Date.now() > deadline) return; // let the assertion report the real state
      await wait(120);
    }
  }
  /** Click a level tab and wait until the engine reports that level. A fixed
   *  sleep races the level-switch echo on a loaded machine, and the assertions
   *  below would then read the PREVIOUS level's presentation. */
  async function switchLevel(id) {
    await click('#level-select');
    await click(`.menu-level[data-level="${id}"]`);
    return play.waitFor((s) => s && s.levelId === id, { read: READ, timeoutMs: 15_000 });
  }
  /** Wait for the page-turn veil to lift. A screenshot taken inside the 560ms
   *  veil is a washed-out frame, not evidence of the layout it is meant to
   *  show, so every screenshot that follows a level switch waits for it. */
  async function settle(timeoutMs = 4_000) {
    await waitForDom(
      () => !document.querySelector('#transition')?.classList.contains('show'), timeoutMs,
    );
    await wait(150);
  }
  const text = (selector) => play.page.evaluate(
    (sel) => document.querySelector(sel)?.textContent?.trim() ?? '', selector,
  );
  const count = (selector) => play.page.evaluate(
    (sel) => document.querySelectorAll(sel).length, selector,
  );
  const uiMetrics = () => play.page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const objective = box('#rule-goal');
    const action = box('#action-note');
    const dock = document.querySelector('.dock');
    const scroll = document.querySelector('.sidebar-scroll');
    const views = document.querySelector('#views');
    const panels = [...document.querySelectorAll('#views .view-panel')];
    const sr = scroll?.getBoundingClientRect();
    return {
      worldShare: box('#world-area').width / innerWidth,
      goalSize: parseFloat(getComputedStyle(document.querySelector('#rule-goal')).fontSize),
      grouped: action.top >= dock.getBoundingClientRect().top && action.bottom <= box('#commit').top,
      onDemand: !box('.detail-formula').width && box('#rule-toggle').width > 0 && !box('#rail-note').height,
      goalFits: objective.height > 0 && objective.bottom < box('#views').top && objective.right < innerWidth,
      viewOverflowX: views ? views.scrollWidth - views.clientWidth : -1,
      viewOverflowY: scroll ? scroll.scrollHeight - scroll.clientHeight : -1,
      visiblePanels: panels.filter((p) => {
        const r = p.getBoundingClientRect();
        return r.top >= (sr?.top ?? 0) - 1 && r.bottom <= (sr?.bottom ?? 0) + 1;
      }).length,
    };
  });

  async function toggle(v, a, b) {
    await click(pixel(v, a, b));
    // State echo is asynchronous; wait for the draft projection to settle.
    await wait(170);
  }

  /** Commit, sampling the animation read projection to prove real interpolation. */
  async function commit(sampleAnimation = false) {
    let enabled = false;
    for (let i = 0; i < 25 && !enabled; i += 1) {
      enabled = await play.page.evaluate(() => !document.querySelector('#commit')?.disabled);
      if (!enabled) await wait(100);
    }
    assert(enabled, 'commit stayed disabled after a draft change');
    await click('#commit');
    const phases = [];
    for (let i = 0; sampleAnimation && i < 8; i += 1) {
      phases.push((await state()).animation);
      await wait(95);
    }
    // A slow owner browser may still be delivering the final walk beat. The
    // next phase must not send pointer input while the UI intentionally
    // ignores edits during that beat.
    await play.waitFor((s) => s && !s.hasDraftChanges && s.animation === 'settled', {
      read: READ, timeoutMs: 10_000,
    });
    await waitForDom(() => document.querySelector('#draft-tools')?.hidden === true
      && document.querySelector('#anim-status')?.hidden === true);
    return phases;
  }

  /** Drive a cell to an explicit state. A blind toggle silently corrupts a
   *  solution when a level's opening drawing already differs from what the
   *  solution assumes, so the acceptance path states the target, not the flip. */
  async function setCell(v, a, b, want) {
    const isOn = await play.page.evaluate(
      (sel) => document.querySelector(sel)?.classList.contains('on') ?? null,
      pixel(v, a, b),
    );
    assert.notEqual(isOn, null, `cell not found: ${v}(${a},${b})`);
    if (isOn !== want) {
      await click(pixel(v, a, b));
      const deadline = Date.now() + 4_000;
      for (;;) {
        const echoed = await play.page.evaluate(
          ({ selector, target }) => document.querySelector(selector)?.classList.contains('on'),
          { selector: pixel(v, a, b), target: want },
        );
        if (echoed === want) break;
        assert(Date.now() < deadline, `draft echo did not reach ${v}(${a},${b})=${want}`);
        await wait(80);
      }
    }
  }

  async function phase(cells) {
    for (const [v, a, b, want] of cells) await setCell(v, a, b, want);
    return commit();
  }

  // The presentation can offset a shared tile, never the logical cells.
  function checkMiniatures(snapshot) {
    const { figures, destinations, residentFigures } = snapshot.presentation;
    assert.equal(residentFigures, snapshot.residents.length);
    assert.equal(destinations.length, snapshot.residents.length);
    for (const r of snapshot.residents) {
      const figure = figures.find(f => f.id === r.id);
      assert.equal(figure?.shape, r.shape);
      assert.equal(figure.joints, r.shape === 'bear' ? 9 : 10);
      assert(figure.pose?.eye > 0 && figure.pose.eye <= 1);
      assert(figure.scale > 0 && figure.scale <= 1);
      assert(Math.abs(figure.pos[0] - r.position[0]) < 0.3 && Math.abs(figure.pos[2] - r.position[2]) < 0.3);
      const seal = destinations.find(d => d.id.endsWith(':' + r.id));
      assert.equal(seal?.color, r.color);
      if (r.arrived) {
        assert.equal(seal.id, 'goal:' + r.id);
        assert.deepEqual(seal.pos.map(v => Math.round(v) || 0), r.position);
      }
    }
    for (const group of [figures, destinations]) {
      for (let i = 0; i < group.length; i += 1) {
        for (const other of group.slice(i + 1)) {
          const distance = Math.hypot(...group[i].pos.map((v, j) => v - other.pos[j]));
          assert(distance > 0.4, 'overlapping miniatures on ' + snapshot.levelId);
        }
      }
    }
  }

  // R00 — B4 opening menu. Acceptance must dismiss it with REAL browser
  // input, exactly as a player does; a `?play=1` deep link legitimately skips.
  await play.step('r00-opening-menu', async () => {
    const menu = await play.page.evaluate(() => {
      const el = document.querySelector('#menu');
      return { present: !!el, hidden: el?.hidden ?? true };
    });
    assert(menu.present, 'opening menu element is missing');
    if (!menu.hidden) {
      await play.screenshot('r00-opening-menu');
      await click('#menu-start');
      await wait(500);
      assert.equal(
        await play.page.evaluate(() => document.querySelector('#menu').hidden),
        true,
        'menu did not close after Start',
      );
    }
  });

  const initial = await play.waitFor((s) => s && s.levelId === '01', {
    read: READ, timeoutMs: 30_000,
  });

  // R01 — three-view editor, formula and a committed world exist from frame one.
  await play.step('r01-three-views', async () => {
    await play.screenshot('r01-three-views');
    assert.equal(initial.levelId, '01');
    checkMiniatures(initial);
    assert.equal(initial.presentation.destinations[0].id, 'goal:a');
    assert(Math.abs(initial.presentation.figures[0].pose.pitch) < 0.30, 'idle gaze is too steep');
    assert(initial.voxels > 0, 'initial world must contain fixed voxels');
    assert.equal(initial.hasDraftChanges, false);
    assert.equal(await count('#views .view-panel'), 3);
    assert((await text('.detail-formula')).includes('V(x,y,z) = F(x,y)'));
    assert.equal(await count('#sidebar .menu-level'), 0, 'the full index must stay out of the editing panel');
    await click('#level-select');
    assert.equal(await count('.menu-level'), 25);
    const chapters = await play.page.evaluate(() => [...document.querySelectorAll('.chapter-group')].map((group) => ({
      title: document.getElementById(group.getAttribute('aria-labelledby')).textContent,
      levels: group.querySelectorAll('.menu-level').length,
    })));
    assert.deepEqual(chapters, [
      { title: '启蒙', levels: 3 }, { title: '变化', levels: 4 },
      { title: '进阶', levels: 8 }, { title: '高层', levels: 10 },
    ]);
    assert.equal(await count('.menu-level[aria-current="step"][data-level="01"]'), 1);
    await play.screenshot('r01-level-selection');
    await click('#menu-levels');
  });

  // R02 — a pixel edit is a DRAFT: visible in the editor, not yet in the world.
  let draft;
  await play.step('r02-draft-does-not-rewrite', async () => {
    await toggle('F', 1, 0);
    draft = await state();
    await play.screenshot('r02-draft');
    assert.equal(draft.hasDraftChanges, true);
    assert.deepEqual(draft.presentation.draftShells, ['added']);
    assert.equal(draft.voxels, initial.voxels, 'draft leaked into the committed world');
    assert.equal(draft.writes, 0);
    await switchLevel('01');
    await settle();
    assert.equal((await state()).hasDraftChanges, true, 'selecting the active level erased the draft');
    assert.equal(await count('#next[hidden]'), 1, 'free navigation belongs in the header while editing');
    const watching = (await state()).presentation.figures[0];
    assert(watching.pose.look > 0.35, 'the visible bridge should draw the cat’s gaze');
    assert(watching.pose.pitch > 0.04, 'the cat should look down at the path');
    assert.deepEqual(watching.pos, initial.presentation.figures[0].pos);
    await play.screenshot('r02-return-to-draft');
  });

  // R03 — commit rewrites the world, advances the BFS resident and animates.
  let solved;
  await play.step('r03-commit-and-animation', async () => {
    const phases = await commit(true);
    solved = await state();
    await play.screenshot('r03-commit');
    assert.equal(solved.writes, 1);
    assert.equal(solved.complete, true);
    assert(solved.residents.every((r) => r.arrived), 'resident did not arrive');
    assert(solved.voxels > initial.voxels, 'no new voxel was built');
    assert(phases.some((p) => p === 'rebuild' || p === 'walking'), `no animation phase: ${phases}`);
    assert.equal(await count('#clear-card'), 1);
    assert((await text('#clear-par')).includes('最优解'));
  });

  // R04 — undo restores the previous world; reset clears progress and draft.
  await play.step('r04-undo-and-reset', async () => {
    await click('#undo');
    await wait(300);
    const undone = await state();
    assert.equal(undone.writes, 0);
    assert.equal(undone.complete, false);
    assert.equal(undone.hasDraftChanges, false);
    await tool('#reset');
    await wait(300);
    const reset = await state();
    await play.screenshot('r04-undo-reset');
    assert.equal(reset.writes, 0);
    assert.equal(reset.voxels, initial.voxels);
  });

  // R05 — a ghost voxel in protected space is refused BEFORE it can be committed.
  await play.step('r05-ghost-voxel-blocked', async () => {
    await switchLevel('04');
    await toggle('F', 3, 2);
    await toggle('T', 3, 3);
    await toggle('S', 3, 2);
    await wait(250);
    const blocked = await state();
    await play.screenshot('r05-ghost-voxel');
    assert(blocked.conflictReasons.some((r) => r.includes('保护空间')), JSON.stringify(blocked));
    assert(blocked.presentation.draftShells.includes('conflict'));
    assert.equal(await count('.pixel.editable[data-conflict]'), 3);
    assert.equal(await count('#commit.blocked:disabled'), 1);
    assert.deepEqual(blocked.reach.map(r => r.steps), [0, 0, 0]);
    assert.equal(blocked.presentation.routePads, 0);
    assert.equal(await count('#progress .will-walk, #progress .reach-note'), 0);
    assert.equal(blocked.writes, 0);
    assert.equal(blocked.hasDraftChanges, true);
    await tryDisabled('#commit');
    await play.page.keyboard.press('Enter');
    await wait(300);
    assert.equal((await state()).writes, 0, 'illegal rewrite was accepted');
    await tool('#reset');
    await wait(250);
  });

  // R06 — every campaign page is solvable with the documented optimal rewrite
  // count. Cells are stated as TARGET states (view, a, b, lit), so the script
  // asserts the level's real opening drawing instead of assuming it. minWrites
  // is proven by the exhaustive search in solvability.test.ts.
  const on = (v, a, b) => [v, a, b, true];
  const off = (v, a, b) => [v, a, b, false];
  const solutions = [
    { id: '02', writes: 1, phases: [[on('F', 1, 0), off('T', 1, 2)]] },
    // L03 teaches that one rewrite may build two bridges at once.
    { id: '03', writes: 1, phases: [[on('F', 2, 0), on('S', 0, 0)]] },
    { id: '04', writes: 2, phases: [[on('F', 3, 2), on('T', 3, 3)], [off('T', 3, 3), on('S', 3, 2)]] },
    { id: '05', writes: 3, phases: [[on('F', 3, 0)], [off('F', 3, 0), on('S', 3, 0)], [on('F', 3, 0), off('S', 3, 0)]] },
    // L06 is the first phase page: two gate pairs, one resident, no wasted step.
    { id: '06', writes: 2, phases: [[on('F', 3, 0), on('S', 0, 0)], [off('F', 3, 0), on('F', 4, 0), on('S', 1, 0)]] },
    {
      id: '07', writes: 3, phases: [
        [on('F', 4, 0), on('S', 6, 0)],
        [off('F', 5, 0), off('F', 4, 0), on('F', 0, 0), off('S', 6, 0), on('S', 2, 0)],
        [on('F', 5, 0), off('S', 2, 0)],
      ],
    },
    {
      id: '08', writes: 4, phases: [
        [on('F', 3, 0), on('S', 1, 0)],
        [off('F', 3, 0), on('F', 5, 0), off('S', 1, 0), on('S', 4, 0)],
        [off('F', 5, 0), on('F', 4, 0), off('S', 4, 0), on('S', 5, 0)],
        [off('F', 4, 0), on('F', 1, 0), off('S', 5, 0), on('S', 3, 0)],
      ],
    },
    {
      id: '09', writes: 5, phases: [
        [on('F', 4, 0), on('S', 2, 0)],
        [off('F', 4, 0), on('F', 6, 0), off('S', 2, 0), on('S', 5, 0)],
        [off('F', 6, 0), on('F', 5, 0), off('S', 5, 0), on('S', 6, 0)],
        [off('F', 5, 0), on('F', 2, 0), off('S', 6, 0), on('S', 4, 0)],
        [off('F', 2, 0), on('F', 4, 0), off('S', 4, 0), on('S', 2, 0)],
      ],
    },
    // 10-15 are promoted generator pages; these phases are the solver's own
    // shortest solutions, so the run still proves each page's minWrites.
    {
      id: '10', writes: 5, phases: [
        [on('F', 4, 0), on('S', 6, 0), off('S', 2, 0)],
        [off('F', 4, 0), on('F', 6, 0), off('S', 6, 0), on('S', 4, 0)],
        [off('F', 6, 0), on('F', 2, 0), off('S', 4, 0), on('S', 0, 0), on('S', 2, 0)],
        [on('F', 4, 0), on('S', 6, 0)],
        [off('F', 4, 0), off('S', 6, 0), off('S', 2, 0)],
      ],
    },
    {
      id: '11', writes: 5, phases: [
        [on('F', 6, 0), on('S', 3, 0)],
        [on('F', 2, 0), off('S', 0, 0), on('S', 6, 0)],
        [off('F', 6, 0), off('S', 3, 0)],
        [on('F', 6, 0), off('F', 2, 0), on('S', 3, 0), off('S', 6, 0)],
        [on('F', 2, 0), on('S', 0, 0), on('S', 6, 0)],
      ],
    },
    {
      id: '12', writes: 5, phases: [
        [on('F', 0, 0), on('S', 2, 0)],
        [on('F', 4, 0), on('S', 0, 0)],
        [off('F', 4, 0), off('F', 0, 0), on('F', 6, 0), off('S', 0, 0), off('S', 2, 0), on('S', 4, 0)],
        [on('F', 1, 0), off('F', 6, 0), on('S', 6, 0), off('S', 4, 0)],
        [on('F', 4, 0), on('S', 0, 0)],
      ],
    },
    {
      id: '13', writes: 6, phases: [
        [on('F', 1, 0), on('S', 4, 0), off('S', 2, 0)],
        [on('F', 2, 0), on('S', 3, 0)],
        [off('F', 1, 0), off('F', 2, 0), on('F', 4, 0), off('S', 4, 0), off('S', 3, 0), on('S', 1, 0)],
        [on('F', 1, 0), off('F', 4, 0), on('S', 4, 0), on('S', 2, 0), off('S', 1, 0)],
        [on('F', 2, 0), on('S', 3, 0), off('S', 2, 0)],
        [off('F', 1, 0), off('F', 2, 0), on('F', 4, 0), off('S', 4, 0), off('S', 3, 0), on('S', 2, 0), on('S', 1, 0)],
      ],
    },
    {
      id: '14', writes: 6, phases: [
        [on('F', 3, 0), on('S', 6, 0)],
        [on('F', 2, 0), off('F', 3, 0), on('S', 5, 0), off('S', 6, 0)],
        [on('F', 1, 0), off('F', 2, 0), on('S', 4, 0), off('S', 5, 0)],
        [on('F', 2, 0), on('S', 5, 0)],
        [off('F', 1, 0), off('F', 2, 0), on('F', 3, 0), off('S', 4, 0), off('S', 5, 0), on('S', 6, 0)],
        [on('F', 0, 0), on('S', 3, 0)],
      ],
    },
    {
      id: '15', writes: 6, phases: [
        [on('F', 4, 0), on('S', 3, 0)],
        [on('F', 5, 0), off('F', 4, 0), on('S', 2, 0), off('S', 3, 0)],
        [off('F', 5, 0), on('F', 3, 0), off('S', 2, 0), on('S', 4, 0)],
        [on('F', 5, 0), on('S', 2, 0)],
        [off('F', 5, 0), off('F', 3, 0), on('F', 2, 0), off('S', 2, 0), off('S', 4, 0), on('S', 5, 0)],
        [on('F', 4, 0), on('S', 3, 0)],
      ],
    },
    // Chapter IV is the real upper-floor family: four authored teaching pages,
    // then stable raised-generator pages at the same solver-proven write bands.
    { id: '16', writes: 1, phases: [[on('F', 1, 2), on('F', 2, 2)]] },
    { id: '17', writes: 1, phases: [[on('F', 2, 1), on('T', 2, 2), on('S', 2, 3)]] },
    { id: '18', writes: 2, phases: [[off('F', 3, 3), on('F', 3, 2), on('S', 1, 2)], [off('F', 3, 2), off('S', 1, 2), on('F', 1, 2), on('S', 3, 2)]] },
    { id: '19', writes: 2, phases: [[on('F', 3, 1), on('F', 1, 2)], [off('F', 1, 2), on('F', 1, 1), on('F', 3, 2)]] },
    {
      id: '20', writes: 4, phases: [
        [on('F', 0, 2), on('S', 5, 2)],
        [off('F', 0, 2), on('F', 4, 2), off('S', 5, 2), on('S', 6, 2)],
        [off('F', 4, 2), on('F', 2, 2), off('S', 6, 2), on('S', 0, 2)],
        [on('F', 0, 2), on('S', 5, 2)],
      ],
    },
    {
      id: '21', writes: 4, phases: [
        [on('F', 4, 2), on('F', 2, 2), on('S', 2, 2), on('S', 3, 2)],
        [off('F', 4, 2), off('F', 2, 2), on('F', 1, 2), off('S', 2, 2), off('S', 3, 2), on('S', 1, 2)],
        [on('F', 2, 2), off('F', 1, 2), on('S', 3, 2), off('S', 1, 2)],
        [on('F', 4, 2), off('F', 2, 2), on('S', 2, 2), off('S', 3, 2)],
      ],
    },
    {
      id: '22', writes: 5, phases: [
        [on('F', 1, 2), on('F', 6, 2), on('S', 0, 2), on('S', 4, 2)],
        [on('F', 2, 2), on('S', 6, 2)],
        [off('F', 1, 2), off('F', 2, 2), off('F', 6, 2), on('F', 0, 2), off('S', 0, 2), off('S', 6, 2), off('S', 4, 2), on('S', 3, 2)],
        [on('F', 2, 2), on('F', 6, 2), off('F', 0, 2), on('S', 6, 2), on('S', 4, 2), off('S', 3, 2)],
        [on('F', 1, 2), off('F', 2, 2), on('S', 0, 2), off('S', 6, 2)],
      ],
    },
    {
      id: '23', writes: 5, phases: [
        [on('F', 1, 2), on('S', 5, 2), off('S', 4, 2)],
        [off('F', 1, 2), on('F', 4, 2), off('S', 5, 2), on('S', 2, 2)],
        [on('S', 4, 2)],
        [on('F', 3, 2), off('F', 4, 2), on('S', 3, 2), off('S', 2, 2)],
        [on('F', 1, 2), on('S', 5, 2)],
      ],
    },
    {
      id: '24', writes: 6, phases: [
        [on('F', 1, 2), on('S', 4, 2), off('S', 2, 2)],
        [on('F', 2, 2), on('S', 3, 2)],
        [off('F', 1, 2), off('F', 2, 2), on('F', 4, 2), off('S', 4, 2), off('S', 3, 2), on('S', 1, 2)],
        [on('F', 1, 2), off('F', 4, 2), on('S', 4, 2), on('S', 2, 2), off('S', 1, 2)],
        [on('F', 2, 2), on('S', 3, 2), off('S', 2, 2)],
        [off('F', 1, 2), off('F', 2, 2), on('F', 4, 2), off('S', 4, 2), off('S', 3, 2), on('S', 2, 2), on('S', 1, 2)],
      ],
    },
    {
      id: '25', writes: 6, phases: [
        [off('F', 2, 2), on('F', 6, 2), on('S', 2, 2)],
        [off('F', 6, 2), on('F', 1, 2), off('S', 2, 2), on('S', 3, 2)],
        [on('F', 6, 2), on('S', 2, 2)],
        [on('F', 2, 2), off('F', 6, 2), off('F', 1, 2), off('S', 2, 2), off('S', 3, 2)],
        [on('F', 5, 2), on('S', 5, 2)],
        [off('F', 2, 2), on('F', 6, 2), off('F', 5, 2), on('S', 2, 2), off('S', 5, 2)],
      ],
    },
  ];
  const cleared = [{ id: solved.levelId, writes: solved.writes, voxels: solved.voxels }];
  for (const level of solutions) {
    await play.step(`r06-level-${level.id}`, async () => {
      if (level === solutions[0]) {
        await switchLevel(level.id);
      } else {
        assert.equal(await text('#next'), '下一关');
        await click('#next');
        await play.waitFor((s) => s?.levelId === level.id, { read: READ, timeoutMs: 15_000 });
      }
      await settle();
      assert(!(await text('#detail-points')).includes('待落笔验证'));
      if (level.id === '17') {
        const original = await play.page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        for (const [width, height] of [[1050, 774], [1020, 650], [960, 720], [1280, 600]]) {
          await play.page.setViewportSize({ width, height });
          await settle();
          const geometry = await play.page.evaluate(() => {
            const drawings = document.querySelector('#views');
            const bounds = drawings.getBoundingClientRect();
            const children = [...drawings.children].map(n => n.getBoundingClientRect());
            const header = document.querySelector('.prelude').getBoundingClientRect();
            const dock = document.querySelector('.dock').getBoundingClientRect();
            return {
              hasRoom: header.bottom <= bounds.top + 1 && bounds.bottom <= dock.top + 1,
              count: drawings.querySelectorAll('.view-panel:not([hidden])').length,
              over: drawings.scrollWidth - drawings.clientWidth,
              inside: children.every(box => box.left >= bounds.left - 1 && box.right <= bounds.right + 1),
            };
          });
          assert(geometry.hasRoom, `sheet clipped at ${width}x${height}: ${JSON.stringify(geometry)}`);
          assert(geometry.count === 3 && geometry.over <= 2 && geometry.inside,
            `drawing overflow at ${width}x${height}: ${JSON.stringify(geometry)}`);
          await play.screenshot(`r06-two-heights-${width}`);
        }
        await play.page.setViewportSize(original);
        await settle();
      }
      if (level.id === '03') {
        await setCell('F', 2, 0, true);
        await setCell('S', 2, 0, true);
        const blocked = await play.waitFor(s => s.conflictReasons.length > 0, { read: READ });
        assert.equal(blocked.writes, 0);
        assert(await play.page.locator('#commit').isDisabled());
        await play.screenshot('r06-middle-lane-conflict');
        await setCell('S', 2, 0, false);
      }
      if (level.id === '06') {
        await setCell('F', 4, 0, true);
        await setCell('S', 1, 0, true);
        const exit = await play.waitFor(s => s.draftEditCount === 2, { read: READ });
        assert.equal(exit.reach[0].steps, 0, 'the exit alone bypassed the checkpoint');
        await play.screenshot('r06-exit-first');
        await setCell('F', 4, 0, false);
        await setCell('S', 1, 0, false);
      }
      if (level.id === '04' || level.id === '25') {
        await play.screenshot(`r06-rules-before-edit-${level.id}`);
      }
      for (let i = 0; i < level.phases.length; i += 1) {
        if (['03', '04', '06', '16', '17', '18', '19'].includes(level.id) && i === 0) {
          for (const args of level.phases[i]) await setCell(...args);
          const preview = await play.waitFor(s => s.hasDraftChanges && s.reach.some(r => r.steps), { read: READ });
          assert.deepEqual(preview.reach.map(r => r.steps > 0),
            level.id === '04' ? [true, true, false] : preview.residents.map(() => true));
          await play.screenshot(`r06-route-${level.id}`);
          await commit();
        } else if (level.id === '05' && i === 1) {
          for (const args of level.phases[i]) await setCell(...args);
          await play.waitFor(s => s?.presentation.draftShells.includes('removed'), { read: READ });
          await settle();
          await play.screenshot('r06-bridge-replacement');
          await commit();
        } else {
          await phase(level.phases[i]);
        }
        const scene = await state();
        checkMiniatures(scene);
        assert.equal(scene.presentation.draftShells.length, 0);
        if (level.id === '05' && i < 2) {
          const seal = scene.presentation.destinations[0];
          assert.equal(seal.id, i === 0 ? 'checkpoint:a' : 'goal:a');
          assert.equal(seal.pos[0], i === 0 ? 4 : 2);
          await play.screenshot(i === 0 ? 'r06-next-checkpoint' : 'r06-star-goal');
        }
        if (level.id === '08' && i === 1) {
          assert.deepEqual(scene.residents[0].position, scene.residents[1].position);
          assert(scene.presentation.figures.every(f => f.scale < 1));
          await play.screenshot('r06-shared-platform');
        }
        if (level.id === '08' && i === 0) {
          // R07 — a legal-but-incomplete rewrite explains exactly who is stuck.
          const diagnosis = await text('#stuck');
          await play.screenshot('r07-stuck-diagnosis');
          assert(diagnosis.includes('居民 A') && diagnosis.includes('缺少支撑方块'), diagnosis);
          const desktop = play.page.viewportSize();
          await play.page.setViewportSize({ width: 360, height: 640 });
          await settle();
          await click('#read-note');
          assert(await play.page.locator('#full-note').isVisible());
          assert((await text('#full-note')).includes('居民 B'));
          assert((await text('#full-note')).includes('缺少支撑方块'));
          await play.screenshot('r07-read-full-diagnosis');
          await play.page.keyboard.press('Escape');
          assert(!await play.page.locator('#full-note').isVisible());
          const beforeLocate = (await storedGame()).resume;
          await click('#locate-note');
          await play.page.locator('.pixel[data-located]:focus').waitFor({ state: 'visible', timeout: 4_000 });
          assert.deepEqual((await storedGame()).resume, beforeLocate);
          await play.screenshot('r07-locate-missing-support');
          await play.page.setViewportSize(desktop);
          await settle();
        }
      }
      const done = await state();
      // The closing plate only replaces the teaching plate once the walk has
      // SETTLED, so a screenshot taken right after the last commit can catch a
      // resident still en route. Wait for the rail to leave rule mode.
      await waitForDom(() => document.querySelector('#rail-note')?.dataset.mode !== 'rule', 6_000);
      await settle();
      await play.screenshot(`r06-level-${level.id}`);
      // R30b — the closing plate offers exactly one secondary action, and while
      // today's page is still waiting that is what it offers. Every page in
      // this run is cleared at par without a hint, so nothing competes for it.
      const hook = await text('#clear-hook');
      assert(hook.includes('今日一题'), `the closing plate lost its daily hook: ${hook}`);
      assert.equal(done.writes, level.writes, `level ${level.id} writes`);
      assert.equal(done.minWrites, level.writes);
      assert.equal(done.complete, true, `level ${level.id} not complete`);
      if (level.id === '08') {
        // R07 — the par badge compares the real solve to the proven minimum.
        assert((await text('#clear-par')).includes('最优解'));
        assert((await text('#best')).includes('最优 4'));
      }
      cleared.push({ id: level.id, writes: done.writes, voxels: done.voxels });
    });
  }

  // R08 — the final level closes the campaign and allows replaying the ending.
  await play.step('r08-final-level', async () => {
    assert((await text('#clear-next')).includes('25 关已完成'));
    assert.equal(await count('.menu-level'), 25);
    // The ending curtain is the one place that used to count pages in prose:
    // "九张图纸" outlived two expansions of the campaign.
    assert((await text('.ending-body')).includes('25 张图纸'), 'ending prose must count the real pages');
    assert((await text('#ending-stats')).includes('25 关全部完成'));
    await play.screenshot('r08-final-level');
    await click('#ending-close');
    assert.equal(await text('#next'), '看结局');
    await play.screenshot('r08-revisit-ending');
    await click('#next');
    assert.equal(await play.page.evaluate(() => document.activeElement.id), 'ending-close');
    await click('#ending-close');
  });

  // R09 — a reload reproduces the opening state (no hidden persistent mutation).
  await play.step('r09-reload', async () => {
    await play.reload();
    const fresh = await play.waitFor((s) => s && s.levelId === '01', {
      read: READ, timeoutMs: 30_000,
    });
    await play.screenshot('r09-reload');
    assert.equal(fresh.writes, 0);
    assert.equal(fresh.complete, false);
    assert.equal(fresh.hasDraftChanges, false);
  });

  // R10 — hover is presentation-only: no full world snapshot may be emitted.
  await play.step('r10-hover-incremental', async () => {
    // Reload restores the opening menu; continue closes it without resetting progress.
    const menuHidden = await play.page.evaluate(() => document.querySelector('#menu')?.hidden ?? true);
    if (!menuHidden) {
      await click('#menu-continue');
      await play.waitFor((s) => s && s.levelId === '25', { read: READ, timeoutMs: 30_000 });
    }
    // Let the level-switch echo settle before measuring hover-only traffic.
    await wait(300);
    const before = await play.page.evaluate(() => Number(document.querySelector('#world-area')?.dataset.stateFrames ?? '0'));
    await play.page.locator(pixel('F', 1, 0)).hover();
    await wait(250);
    const after = await play.page.evaluate(() => Number(document.querySelector('#world-area')?.dataset.stateFrames ?? '0'));
    assert.equal(after, before, 'hover triggered a full state snapshot');
    await play.screenshot('r10-hover-incremental');
  });

  // R11 — continuous resize updates layout/camera only, never the world snapshot.
  await play.step('r11-resize-incremental', async () => {
    const before = await play.page.evaluate(() => Number(document.querySelector('#world-area')?.dataset.stateFrames ?? '0'));
    for (const size of [{ width: 1024, height: 768 }, { width: 800, height: 600 }, { width: 1280, height: 720 }]) {
      await play.page.setViewportSize(size);
      await wait(180);
    }
    const result = await play.page.evaluate(() => {
      const views = document.querySelector('#views');
      return {
        frames: Number(document.querySelector('#world-area')?.dataset.stateFrames ?? '0'),
        overflowX: views ? views.scrollWidth - views.clientWidth : -1,
        panels: document.querySelectorAll('#views .view-panel:not([hidden])').length,
        sidebarShadow: getComputedStyle(document.querySelector('#sidebar')).boxShadow,
      };
    });
    assert.equal(result.frames, before, 'resize triggered a full state snapshot');
    assert(result.overflowX <= 2, `drawing area overflowed after resize: ${result.overflowX}`);
    assert.equal(result.panels, 3, 'desktop resize must keep all three drawings visible');
    assert(result.sidebarShadow !== 'none', 'desktop sidebar lost its separating shadow');
    await play.screenshot('r11-resize-incremental');
  });

  // R12 — phone layout focuses one sheet and keeps editable targets at 44px+.
  await play.step('r12-mobile-focus', async () => {
    await play.page.setViewportSize({ width: 390, height: 844 });
    await wait(350);
    const before = await play.page.evaluate(() => {
      const panel = document.querySelector('#views .view-panel:not([hidden])');
      const cell = panel?.querySelector('.pixel.editable')?.getBoundingClientRect().width ?? 0;
      const world = document.querySelector('#world-area')?.getBoundingClientRect();
      const tabs = document.querySelector('#mobile-view-tabs');
      return {
        panels: document.querySelectorAll('#views .view-panel:not([hidden])').length,
        view: panel?.dataset.view,
        cell,
        tabsVisible: tabs ? getComputedStyle(tabs).display !== 'none' : false,
        worldWidth: world?.width ?? 0,
        worldHeight: world?.height ?? 0,
        titleDisplay: getComputedStyle(document.querySelector('#level-title')).display,
        viewNameDisplay: getComputedStyle(document.querySelector('#views .view-panel:not([hidden]) .view-name')).display,
        sidebarRadius: parseFloat(getComputedStyle(document.querySelector('#sidebar')).borderTopLeftRadius),
        sidebarShadow: getComputedStyle(document.querySelector('#sidebar')).boxShadow,
        dockPaddingBottom: parseFloat(getComputedStyle(document.querySelector('.dock')).paddingBottom),
        viewportFit: document.querySelector('meta[name="viewport"]')?.content.includes('viewport-fit=cover'),
      };
    });
    assert.equal(before.panels, 1, 'phone layout must show one focused drawing');
    assert.equal(before.view, 'F');
    assert(before.tabsVisible, 'phone view switcher is hidden');
    assert(before.cell >= 44, `phone editable target is only ${before.cell}px`);
    assert(before.worldWidth >= 380 && before.worldHeight >= 180, 'phone 3D preview lost its visible area');
    assert.notEqual(before.titleDisplay, 'none', 'mobile keeps the current page visible');
    assert.equal(before.viewNameDisplay, 'none', 'mobile view name duplicates the F/T/S tab');
    assert(before.sidebarRadius >= 16, 'mobile editor lost its rounded panel edge');
    assert(before.sidebarShadow !== 'none', 'mobile editor lost its separating shadow');
    assert(before.dockPaddingBottom >= 14, 'mobile dock lost its safe-area padding');
    assert(before.viewportFit, 'viewport does not opt into safe-area insets');
    await play.page.locator('#mobile-view-tabs button[data-view="T"]').click();
    await wait(250);
    const after = await play.page.evaluate(() => ({
      panels: document.querySelectorAll('#views .view-panel:not([hidden])').length,
      view: document.querySelector('#views .view-panel:not([hidden])')?.dataset.view,
      selected: document.querySelector('#mobile-view-tabs button[data-view="T"]')?.getAttribute('aria-selected'),
    }));
    assert.equal(after.panels, 1);
    assert.equal(after.view, 'T');
    assert.equal(after.selected, 'true');
    await play.screenshot('r12-mobile-focus');
  });

  // R13 — final visual polish: de-duplicated mobile hierarchy and panel depth.
  await play.step('r13-visual-polish', async () => {
    await play.screenshot('r13-visual-polish');
  });

  // R14 — the world reads as a miniature exhibit: plinth, supported blocks and
  // the resident all have deliberate contact shadows.
  await play.step('r14-miniature-stage', async () => {
    await play.page.setViewportSize({ width: 1280, height: 720 });
    const shown = await switchLevel('01');
    assert.equal(shown.presentation.stages, 1, 'display plinth is missing');
    assert.equal(shown.presentation.blockContactShadows, 2, 'L01 support shadows are incomplete');
    assert.equal(shown.presentation.residentFigures, 1, 'resident figure is missing');
    assert.equal(shown.presentation.residentContactShadows, 1, 'resident contact shadow is missing');
    assert.equal(shown.presentation.temporaryFades, 0, 'settled scene retained a temporary fade');
    await settle();
    await play.screenshot('r14-miniature-stage');
  });

  // R15 — the tall multi-resident level shows three distinct animal silhouettes
  // and the stable per-cell material variation.
  await play.step('r15-resident-figures', async () => {
    const shown = await switchLevel('04');
    assert.equal(shown.presentation.stages, 1, 'L04 plinth is missing after level switch');
    checkMiniatures(shown);
    assert.deepEqual(shown.presentation.figures.map(f => f.shape), ['cat', 'rabbit', 'bear']);
    assert.equal(shown.presentation.residentFigures, 3, 'L04 must render three resident figures');
    assert.equal(shown.presentation.residentContactShadows, 3, 'L04 resident contact shadows are incomplete');
    for (const variant of ['fixed:0', 'fixed:1', 'fixed:2']) {
      assert(shown.presentation.materialVariants.includes(variant), `missing material ${variant}`);
    }
    await settle();
    await play.screenshot('r15-resident-figures');
  });

  // R16 — a rewrite is visibly in motion, then settles with its new support
  // shadow and no temporary entities left behind.
  await play.step('r16-rebuild-motion', async () => {
    await switchLevel('01');
    await wait(200);
    await toggle('F', 1, 0);
    await click('#commit');
    // Sample the short walk before saving a PNG. On a busy machine the
    // encode alone can outlast both steps across the bridge.
    const moving = await play.waitFor(s => Math.abs(s.presentation.figures[0].pose.stride) > 0.1,
      { read: READ, timeoutMs: 2200 });
    assert(moving.animation === 'rebuild' || moving.animation === 'walking', `animation was ${moving.animation}`);
    assert.equal(moving.presentation.stages, 1, 'plinth disappeared during rebuild');
    assert(Math.abs(moving.presentation.figures[0].pose.yaw - Math.PI / 2) < 0.01);
    assert(Math.abs(moving.presentation.figures[0].pose.pitch) < 0.12, 'walk with eyes ahead');
    await play.screenshot('r16-rebuild-motion');
    // A PNG capture can outlast the whole celebration. Replay through the
    // normal controls and observe arrival without an encode in the middle.
    await play.waitFor(s => s.complete && s.animation === 'settled', { read: READ });
    await click('#undo');
    await play.waitFor(s => s.writes === 0 && !s.complete && s.animation === 'settled', { read: READ });
    await setCell('F', 1, 0, true);
    await click('#commit');
    const arrival = await play.waitFor(s => s.presentation.arrivalLights === 1
      && s.presentation.figures[0].pose.wave > 0.65 && s.presentation.arrivalZoom > 0.012, { read: READ });
    assert(arrival.complete && arrival.residents.every(r => r.arrived));
    assert(arrival.presentation.arrivalZoom <= 0.028);
    await play.screenshot('r16-arrival-wave');
    await play.waitFor(s => s.animation === 'settled', { read: READ });
    const settled = await state();
    assert.equal(settled.animation, 'settled', 'rebuild did not settle');
    assert.equal(settled.presentation.blockContactShadows, 3, 'new block shadow did not settle');
    assert.equal(settled.presentation.arrivalLights, 0);
    assert.equal(settled.presentation.arrivalZoom, 0);
    assert.equal(settled.presentation.temporaryFades, 0, 'temporary fade entities leaked');
  });

  // R17 — reload recreates the same display presentation without hidden leaks.
  await play.step('r17-stage-reload', async () => {
    await play.reload();
    const fresh = await play.waitFor((s) => s && s.levelId === '01', {
      read: READ, timeoutMs: 30_000,
    });
    const menuHidden = await play.page.evaluate(() => document.querySelector('#menu')?.hidden ?? true);
    if (!menuHidden) {
      await click('#menu-continue');
      await wait(350);
    }
    checkMiniatures(fresh);
    assert.equal(fresh.presentation.stages, 1, 'plinth was not recreated after reload');
    assert.equal(fresh.presentation.residentFigures, 1, 'resident figure was not recreated after reload');
    assert.equal(fresh.presentation.temporaryFades, 0, 'reload retained temporary fade entities');
    await play.screenshot('r17-stage-reload');
  });

  // The camera reference lives in Rules, including on short windows where
  // a CSS pseudo-element previously put the same instructions back.
  async function checkWorldReadout() {
    const info = await play.page.evaluate(() => {
      const readout = document.querySelector('#world-readout');
      return {
        text: readout.parentElement.innerText.trim(),
        after: getComputedStyle(readout, '::after').content,
      };
    });
    assert(info.text.includes('(x, z)'));
    assert.doesNotMatch(info.text + info.after, /拖动旋转|滚轮缩放|双指缩放|查来源/);
  }

  // R18/R19 — primary actions stay next to feedback, with full rules on demand.
  function checkEditor(ui) {
    assert(ui.onDemand && ui.grouped && ui.goalFits, JSON.stringify(ui));
    assert(ui.worldShare >= 0.595 && ui.worldShare <= 0.65, JSON.stringify(ui));
    assert(ui.goalSize >= 13, 'small goal text');
  }
  await play.step('r18-editor-1280x720', async () => {
    await play.page.setViewportSize({ width: 1280, height: 720 });
    await switchLevel('02');
    await switchLevel('01');
    await wait(200);
    const ui = await uiMetrics();
    checkEditor(ui);
    assert.equal(ui.visiblePanels, 3, 'roomy desktop must keep all three drawings visible');
    assert(ui.viewOverflowX <= 2 && ui.viewOverflowY <= 2, `roomy drawing area overflowed: ${JSON.stringify(ui)}`);
    await settle();
    await checkWorldReadout();
    await play.screenshot('r18-editor-1280x720');
  });

  // R19 — all drawings remain visible at laptop height.
  await play.step('r19-editor-1280x600', async () => {
    await play.page.setViewportSize({ width: 1280, height: 600 });
    await switchLevel('04');
    await wait(200);
    const ui = await uiMetrics();
    checkEditor(ui);
    assert.equal(ui.visiblePanels, 3, 'short desktop must keep all three drawings visible');
    assert(ui.viewOverflowX <= 2 && ui.viewOverflowY <= 2, `short drawing area overflowed: ${JSON.stringify(ui)}`);
    await settle();
    await checkWorldReadout();
    await play.screenshot('r19-editor-1280x600');
  });

  // R19b — the rule sheet is a real surface, not a decoration: it opens from the
  // level-meta toggle, states the invariant AND this level's own rules, stays
  // inside the rail, and closes from its own button and from Escape. Nothing
  // asserted it before, so a regression there was invisible.
  await play.step('r19b-rule-sheet', async () => {
    await play.page.setViewportSize({ width: 1280, height: 720 });
    await switchLevel('12');
    await wait(200);
    const sheet = () => play.page.evaluate(() => {
      const node = document.querySelector('#rule-detail');
      const rail = document.querySelector('#sidebar').getBoundingClientRect();
      const r = node.getBoundingClientRect();
      return {
        hidden: node.hidden,
        formula: node.querySelector('.detail-formula')?.textContent ?? '',
        goal: node.querySelector('#detail-goal')?.textContent ?? '',
        points: [...node.querySelectorAll('#detail-points li')].map((li) => li.textContent),
        legend: [...node.querySelectorAll('.detail-legend span')].map((s) => s.textContent),
        insideRail: r.left >= rail.left - 1 && r.right <= rail.right + 1 && r.top >= rail.top - 1,
        expanded: document.querySelector('#rule-toggle')?.getAttribute('aria-expanded'),
      };
    });
    assert.equal((await sheet()).hidden, true, 'the rule sheet was open before it was asked for');
    await click('#rule-toggle');
    await waitForDom(() => !document.querySelector('#rule-detail')?.hidden);
    const open = await sheet();
    assert.equal(open.hidden, false, 'the toggle did not open the rule sheet');
    assert.equal(open.expanded, 'true', 'the toggle did not report its expanded state');
    assert(open.formula.includes('V(x,y,z)'), `the sheet lost the invariant: ${open.formula}`);
    assert(open.goal.includes('居民'), `the sheet lost the level goal: ${open.goal}`);
    assert(open.points.length >= 2, `the sheet lost this level's rules: ${JSON.stringify(open.points)}`);
    assert.equal(open.legend.length, 4, `the sheet lost a legend entry: ${JSON.stringify(open.legend)}`);
    assert(open.insideRail, 'the rule sheet escaped the rail');
    await settle();
    await play.screenshot('r19b-rule-sheet');
    await click('#shortcut-detail summary');
    const controls = await play.page.locator('#shortcut-detail').innerText();
    for (const label of ['拖动旋转', '拖动平移', '滚轮缩放', '点击方块', '方向键']) {
      assert(controls.includes(label), 'missing camera instructions: ' + label);
    }
    await play.screenshot('r19b-controls');
    await click('#shortcut-detail summary');
    await click('#rule-detail-close');
    await waitForDom(() => document.querySelector('#rule-detail')?.hidden === true);
    assert.equal((await sheet()).hidden, true, 'the close button did not close the sheet');
    await click('#rule-toggle');
    await waitForDom(() => !document.querySelector('#rule-detail')?.hidden);
    await play.page.keyboard.press('Escape');
    await waitForDom(() => document.querySelector('#rule-detail')?.hidden === true);
    assert.equal((await sheet()).hidden, true, 'Escape did not close the sheet');
  });

  // R20 — the draft answers "would anyone move?" BEFORE a rewrite is spent:
  // the read projection reports each resident's steps, the 3D shows one route
  // pad per walked cell, and the dock rings the residents that would move.
  await play.step('r20-reach-preview', async () => {
    await play.page.setViewportSize({ width: 1280, height: 720 });
    await switchLevel('01');
    await wait(250);
    const before = await state();
    assert.deepEqual(before.reach.map((r) => r.steps), [0], 'an untouched L01 draft must move nobody');
    assert.equal(before.presentation.routePads, 0, 'route pads appeared without a draft');

    await click(pixel('F', 1, 0));
    await wait(300);
    const drafted = await state();
    assert.equal(drafted.reach[0].steps, 2, 'lighting F(1,0) must preview a two-cell walk');
    assert.equal(drafted.reach[0].arrived, false, 'a previewed walk must not report arrival');
    assert.equal(drafted.writes, 0, 'the reach preview must not spend a rewrite');
    assert.equal(drafted.presentation.routePads, 2, 'the 3D route preview did not appear');
    const ui = await play.page.evaluate(() => ({
      walking: document.querySelectorAll('#progress .resident-dot.will-walk').length,
      note: document.querySelector('#progress .reach-note')?.textContent ?? '',
    }));
    assert.equal(ui.walking, 1, 'the dock did not ring the resident that would move');
    assert(ui.note.includes('1'), `the reach note is missing: ${ui.note}`);
    await play.screenshot('r20-reach-preview');

    // The preview must be a promise the commit keeps, not a second truth:
    // toggling the draft back off removes the route again, still with no write.
    await click(pixel('F', 1, 0));
    await wait(250);
    const undone = await state();
    assert.deepEqual(undone.reach.map((r) => r.steps), [0], 'clearing the draft did not clear the reach');
    assert.equal(undone.presentation.routePads, 0, 'clearing the draft left route pads behind');
    assert.equal(undone.writes, 0, 'the preview must never commit');
  });

  // R21 — the hint button is TIERED. A first press says what the rewrite is
  // FOR and which drawings it touches (no cell is ringed); a second press rings
  // the cells without saying which way they move; only the third press names
  // the exact changes. L02 is the level whose answer needs one cell lit AND one
  // closed, so the last tier has to express both directions. The run also
  // proves the accounting: three presses are spent, the clear card reports
  // them, and the menu still shows the nine pages cleared at par without hints.
  await play.step('r21-hint', async () => {
    await switchLevel('02');
    await wait(250);
    const before = await state();
    assert(before.hint, 'the read projection has no hint for an unsolved level');
    assert.deepEqual(before.hint.cells, ['F:1,0:on', 'T:1,2:off'], 'L02 hint must light F(1,0) and close T(1,2)');
    assert.equal(before.hint.remaining, 1, 'L02 needs exactly one rewrite');
    assert.equal(await text('#hint-btn'), '提示', 'the hint button must start with no tier spent');

    const rings = () => play.page.evaluate(() => ({
      on: document.querySelectorAll('.pixel[data-hint="on"]').length,
      off: document.querySelectorAll('.pixel[data-hint="off"]').length,
      cell: document.querySelectorAll('.pixel[data-hint="cell"]').length,
      panels: document.querySelectorAll('.view-panel[data-hint="true"]').length,
    }));
    const hintLine = () => text('#hint');

    await waitForDom(() => {
      const b = document.querySelector('#hint-btn');
      return !!b && !b.disabled;
    });

    // Tier 1 — the idea: which drawings to touch, and what the rewrite buys.
    await click('#hint-btn');
    await waitForDom(() => (document.querySelector('#hint')?.textContent ?? '').startsWith('思路 1/3'));
    const tier1 = await rings();
    assert.equal(tier1.on + tier1.off + tier1.cell, 0, 'tier 1 must not ring a single cell');
    assert.equal(tier1.panels, 2, 'tier 1 must frame the two drawings this rewrite touches');
    const line1 = await hintLine();
    assert(line1.includes('主视图') && line1.includes('俯视图'), `tier 1 does not name the drawings: ${line1}`);
    assert(line1.includes('抵达'), `tier 1 does not say what the rewrite buys: ${line1}`);
    assert.equal(await text('#hint-btn'), '提示 1/3', 'the button must show the tier it reached');
    assert.equal(await play.page.evaluate(() => document.querySelector('#commit')?.disabled ?? false), true,
      'a hint must not touch the draft');
    await play.screenshot('r21-hint-tier1');

    // Tier 2 — the place: the cells are ringed, but not which way they move.
    await click('#hint-btn');
    await waitForDom(() => (document.querySelector('#hint')?.textContent ?? '').startsWith('定位 2/3'));
    const tier2 = await rings();
    assert.equal(tier2.cell, 2, 'tier 2 must ring both cells');
    assert.equal(tier2.on + tier2.off, 0, 'tier 2 must not reveal a direction');
    assert.equal(tier2.panels, 0, 'the tier-1 drawing frame must not survive tier 2');
    assert.equal(await text('#hint-btn'), '提示 2/3');
    await play.screenshot('r21-hint-tier2');

    // Tier 3 — the answer: the cells AND their directions.
    await click('#hint-btn');
    await waitForDom(() => !!document.querySelector('.pixel[data-hint="on"]'));
    const marked = await play.page.evaluate(() => ({
      on: document.querySelector('.pixel[data-hint="on"]')?.getAttribute('aria-label') ?? '',
      off: document.querySelector('.pixel[data-hint="off"]')?.getAttribute('aria-label') ?? '',
      text: document.querySelector('#hint')?.textContent ?? '',
      cardHidden: document.querySelector('#feedback')?.hidden ?? true,
      commitDisabled: document.querySelector('#commit')?.disabled ?? false,
    }));
    assert(marked.on.startsWith('F(1,0)'), `the cell to light was not ringed: ${marked.on}`);
    assert(marked.off.startsWith('T(1,2)'), `the cell to close was not ringed: ${marked.off}`);
    assert(marked.text.includes('F(1,0)') && marked.text.includes('T(1,2)'),
      `the hint sentence is missing a cell: ${marked.text}`);
    assert.equal(marked.cardHidden, false, 'the hint card stayed hidden');
    assert.equal(marked.commitDisabled, true, 'a hint must not touch the draft');
    assert.equal(await text('#hint-btn'), '提示 3/3');
    await play.screenshot('r21-hint');

    // A fourth press has nothing left to buy, and must not spend a tier.
    await click('#hint-btn');
    await wait(150);
    assert((await hintLine()).startsWith('答案 3/3'), 'a fourth press changed the hint');
    assert.equal(await text('#hint-btn'), '提示 3/3', 'a fourth press moved past the last tier');

    // Solved strokes leave the hint. Undo must put them back.
    await toggle('F', 1, 0);
    await waitForDom(() => document.querySelectorAll('.pixel[data-hint]').length === 1);
    assert.equal((await rings()).on, 0);
    assert.equal((await rings()).off, 1);
    assert(!(await hintLine()).includes('F(1,0)'));
    await play.screenshot('r21-one-change-left');
    await click('#undo');
    await play.waitFor(s => !s.hasDraftChanges, { read: READ });
    await waitForDom(() => document.querySelectorAll('.pixel[data-hint]').length === 2);
    assert.equal((await rings()).on, 1);
    await toggle('F', 1, 0);
    await toggle('T', 1, 2);
    await waitForDom(() => document.querySelector('#hint')?.textContent.includes('已按提示画好'));
    assert.equal(await count('.pixel[data-hint]'), 0);
    assert((await hintLine()).includes('改写世界'));
    await play.screenshot('r21-hint-ready');
    await commit();
    const done = await state();
    assert.equal(done.complete, true, 'following the L02 hint did not solve the level');
    assert.equal(done.writes, 1, 'the hinted solution cost the wrong number of rewrites');
    const ringsLeft = await play.page.evaluate(() => document.querySelectorAll('.pixel[data-hint]').length);
    assert.equal(ringsLeft, 0, 'the hint ring outlived the rewrite it described');

    // The clear card owns the hint count: this run spent exactly three presses.
    await waitForDom(() => (document.querySelector('#clear-mini')?.textContent ?? '').includes('提示'));
    const mini = await text('#clear-mini');
    assert(mini.includes('用了 3 次提示'), `the clear card lost the hint count: ${mini}`);
    assert(!(await text('#clear-par')).includes('无提示'), 'a hinted run must not be labelled 无提示');

    // Mastery record: every page was cleared at par without a hint earlier in
    // this run, and a hinted replay must neither add nor remove a mark.
    await openMenuSection('campaign');
    const stats = await text('#menu-stats');
    assert(stats.includes('无提示最优 25 关'), `the menu does not report the flawless pages: ${stats}`);
    assert.equal(await count('.menu-level.flawless'), 25, 'every page must carry its flawless mark');
    // The visible campaign index keeps completion and mastery marks for all
    // 25 pages, grouped under their chapter headings.
    assert.equal(await count('.chapter-group .menu-level'), 25, 'every page belongs to a chapter');
    assert.equal(await count('.menu-level.cleared'), 25, 'a drawn page must read as drawn in the index');
    assert.equal(await count('.menu-level.flawless'), 25, 'a flawless page must carry its mark');
    assert.equal(await count('.chapter-group'), 4, 'the index must retain all four chapters');
    await play.screenshot('r21-menu-flawless');
    await click('#menu-levels');
    await waitForDom(() => document.querySelector('#menu')?.hidden === true);
  });

  // R22 — the long-term hook: the daily puzzle is reachable from INSIDE a level,
  // both realms rebuild it from its id, hints solve it at par, and the clear
  // records a streak the menu then reports. Practice pages share this path.
  await play.step('r22-daily-puzzle', async () => {
    await play.page.setViewportSize({ width: 1280, height: 720 });
    await openMenuSection('daily');
    const status = await text('#menu-daily-status');
    assert(status.length > 0, 'the daily block states nothing about today');
    assert((await text('#menu-daily')).includes('今日一题'), 'the daily button is not labelled');
    assert.equal(await count('.menu-practice button'), 3, 'the practice tiers are missing');
    await play.screenshot('r22-menu-daily');
    await click('#menu-daily');
    const daily = await play.waitFor((s) => s && /^d\d{8}$/.test(s.levelId), {
      read: READ, timeoutMs: 20_000,
    });
    assert(daily.minWrites >= 2, `the daily is trivial: ${daily.minWrites}`);
    assert.equal(await count('.menu-level'), 25, 'the campaign index must retain all 25 levels');
    assert(!(await text('#level-title')).includes('d20'), 'the raw daily id leaked into the title');
    await settle();
    await play.screenshot('r22-daily-puzzle');

    for (let i = 0; i < 12; i += 1) {
      const s = await state();
      if (s.complete) break;
      assert(s.hint && s.hint.cells.length > 0, `the daily offered no hint at rewrite ${i}`);
      for (const cell of s.hint.cells) {
        const [view, coords, want] = cell.split(':');
        const [a, b] = coords.split(',').map(Number);
        const isOn = await play.page.evaluate(
          (sel) => document.querySelector(sel)?.classList.contains('on') ?? false,
          pixel(view, a, b),
        );
        if (isOn !== (want === 'on')) await toggle(view, a, b);
      }
      await commit();
    }
    const done = await state();
    assert.equal(done.complete, true, 'following the hints did not solve the daily');
    assert.equal(done.writes, done.minWrites, 'the hinted daily solve was not optimal');
    assert((await text('#clear-next')).includes('连续'), 'the clear card does not report the streak');
    assert((await text('#clear-next')).includes('周目标 1/5'), 'the daily and menu disagree on the weekly goal');
    await settle();
    await play.screenshot('r22-daily-cleared');

    await openMenuSection('daily');
    const after = await text('#menu-daily-status');
    assert(after.includes('今日已完成') && after.includes('连续 1 天'),
      `the menu does not report the streak: ${after}`);
    await play.screenshot('r22-daily-streak');
    // Close the menu again so the run ends on a playable world.
    await click('#menu-daily');
    await play.waitFor((s) => s && /^d\d{8}$/.test(s.levelId), { read: READ, timeoutMs: 20_000 });
  });

  // R23 — 3D -> drawings: hovering a block asks the engine which voxel is under
  // the pointer, and the three cells that authorise it light up with a note
  // naming them. Hovering a CELL already lights its 3D column (the hover path);
  // this is the half that lets a player read a block back to its sheets.
  await play.step('r23-pick-voxel', async () => {
    await play.page.setViewportSize({ width: 1280, height: 720 });
    // L07 opens on a 22-block ring: enough world for a sweep to land on.
    await switchLevel('07');
    await wait(300);
    await settle();

    // play.mouse takes CANVAS-normalized points ([0,0] = canvas top-left), so the
    // sweep is expressed in the canvas box, not the viewport. The visible 3D strip
    // is only the middle of that canvas (the canvas is shifted left to centre the
    // world in the area), so the grid is built from the two rects.
    const geo = await play.page.evaluate(() => {
      const c = document.querySelector('#app-shell > canvas').getBoundingClientRect();
      const a = document.querySelector('#world-area').getBoundingClientRect();
      return {
        u0: (a.left - c.left) / c.width, u1: (a.right - c.left) / c.width,
        v0: (a.top - c.top) / c.height, v1: (a.bottom - c.top) / c.height,
      };
    });
    const probes = [];
    for (const fy of [0.5, 0.44, 0.56, 0.38, 0.62, 0.32, 0.68]) {
      for (const fx of [0.5, 0.44, 0.56, 0.38, 0.62, 0.32, 0.68]) {
        probes.push({
          x: geo.u0 + (geo.u1 - geo.u0) * fx,
          y: geo.v0 + (geo.v1 - geo.v0) * fy,
        });
      }
    }
    const marks = () => play.page.evaluate(() => ({
      cells: [...document.querySelectorAll('.pixel[data-pick]')]
        .map((p) => `${p.dataset.view}:${p.dataset.a},${p.dataset.b}`),
      kind: document.querySelector('.pixel[data-pick]')?.dataset.pick ?? null,
      note: document.querySelector('#pick-note')?.textContent ?? '',
      hidden: document.querySelector('#pick-note')?.hidden ?? true,
    }));
    const authors = (voxel) => {
      const [x, y, z] = voxel.split(',').map(Number);
      return [`F:${x},${y}`, `T:${x},${z}`, `S:${z},${y}`];
    };

    // 1. Hover: the block under the pointer names its three author cells.
    let picked = null;
    let at = null;
    for (const point of probes) {
      await play.mouse.move(point);
      await wait(180);
      const s = await state();
      if (s.pick) { picked = s.pick; at = point; break; }
    }
    assert(picked, `no probe over the 3D area landed on a block (${probes.length} tried)`);
    const hovered = await marks();
    assert.deepEqual([...hovered.cells].sort(), [...authors(picked)].sort(),
      `the pick of ${picked} did not mark its three author cells`);
    assert.equal(hovered.hidden, false, 'the pick note stayed hidden');
    assert(hovered.note.startsWith((await state()).pickFixed ? '固定平台' : '可改写方块'));
    assert.equal(hovered.kind, 'true', 'a hover must not look pinned');
    for (const cell of authors(picked)) {
      const [view, coords] = cell.split(':');
      assert(hovered.note.includes(`${view}(${coords})`), `the note does not name ${cell}: ${hovered.note}`);
    }
    assert.equal((await state()).pickPinned, false, 'a hover must not pin');

    // End a fast sweep over the empty middle of the ring. The last move
    // must win even when the pointer crosses a block in the same frame.
    await play.mouse.move({ x: (geo.u0 + geo.u1) / 2, y: (geo.v0 + geo.v1) / 2 });
    await wait(180);
    assert.equal((await state()).pick, null, 'a crossed block remained highlighted in the central gap');
    await play.mouse.move(at);
    await wait(180);
    assert.equal((await state()).pick, picked, 'returning to the same block changed its identity');

    // 2. Leaving the 3D area drops a hover: a stale claim about a block the
    // pointer is no longer on is worse than no claim at all. The point is still
    // canvas-normalized, so it is the strip's right edge plus a margin — inside
    // the viewport, over the drawings panel.
    const outside = { x: geo.u1 + 0.2, y: (geo.v0 + geo.v1) / 2 };
    await play.mouse.move(outside);
    await wait(300);
    const gone = await marks();
    assert.equal(gone.cells.length, 0, 'the hover highlight outlived the pointer');
    assert.equal(gone.hidden, true, 'the hover note outlived the pointer');
    assert.equal((await state()).pick, null, 'the engine still reports a hovered voxel');

    // 3. A tap pins the block: the claim is the player's now, so it survives the
    // pointer leaving and can be read on the sheets (and on touch, where there is
    // no hover at all, this is the only way to read a block).
    await play.mouse.move(at);
    await wait(200);
    await play.mouse.click(at);
    await wait(300);
    const pinned = await state();
    assert.deepEqual(pinned.pinPosition, picked.split(',').map(Number));
    assert.equal(pinned.pick, picked, 'the tap did not pin the block under it');
    assert.equal(pinned.pickPinned, true, 'the tap did not pin');
    const pinnedMarks = await marks();
    assert.deepEqual([...pinnedMarks.cells].sort(), [...authors(picked)].sort(),
      'the pinned pick lost its three author cells');
    assert.equal(pinnedMarks.kind, 'pinned', 'the pinned cells do not look pinned');
    assert(pinnedMarks.note.includes('已固定'), `the note does not say it is pinned: ${pinnedMarks.note}`);
    await play.screenshot('r23-pick-voxel');
    const size = play.page.viewportSize();
    await play.page.setViewportSize({ width: 390, height: 844 });
    await waitForDom(() => document.querySelectorAll('.view-panel[hidden]').length === 2);
    assert.deepEqual((await marks()).cells.sort(), authors(picked).sort(), 'resizing lost the pinned cells');
    assert.equal((await state()).pick, picked);
    await play.screenshot('r23-pin-after-resize');
    await play.page.setViewportSize(size);
    await settle();

    // 4. The pin survives the pointer leaving, and a hover must not steal it.
    await play.mouse.move(outside);
    await wait(300);
    assert.equal((await state()).pick, picked, 'the pin died with the pointer');
    assert.equal((await state()).pickPinned, true, 'the pin was dropped on leave');
    assert.equal((await marks()).cells.length, 3, 'the pinned cells went dark on leave');
    const other = probes.find((p) => p !== at);
    await play.mouse.move(other);
    await wait(250);
    assert.equal((await state()).pick, picked, 'a hover stole the pinned block');

    // 5. Escape releases it, and the drawings stop claiming a block nobody holds.
    await play.keyboard.press('Escape');
    await wait(300);
    const released = await marks();
    assert.equal(released.cells.length, 0, 'Escape did not release the pin');
    assert.equal(released.hidden, true, 'the note outlived the pin');
    assert.equal((await state()).pick, null, 'the engine still reports a pinned voxel');
    assert.equal((await state()).pickPinned, false, 'the engine still reports a pin');
    assert.equal((await state()).pinPosition, null);
  });

  // R24 — the pin on a touch screen. There is no hover on a phone, so a tap is
  // the only way to read a block back to the sheets that made it; the whole
  // point of the pin is that this works without a mouse.
  await play.step('r24-touch-pin', async () => {
    await play.page.setViewportSize({ width: 390, height: 844 });
    await wait(400);
    await settle();
    const page = play.page;
    // The owner context was created without touch, and a second context would
    // not be the owner browser — so touch is switched on for this page through
    // CDP, the same channel Playwright itself uses, and switched off afterwards.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    const tap = async (x, y) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    // Page pixels, not canvas-normalized: a touchscreen tap is a real finger at
    // a real place. The grid stays inside the 3D area's middle so no overlay
    // (guide card, compass) can swallow the tap.
    const geo = await page.evaluate(() => {
      const c = document.querySelector('#app-shell > canvas').getBoundingClientRect();
      const a = document.querySelector('#world-area').getBoundingClientRect();
      return {
        canvas: { left: c.left, top: c.top, width: c.width, height: c.height },
        area: { left: a.left, top: a.top, width: a.width, height: a.height },
      };
    });
    const taps = [];
    for (const fy of [0.5, 0.42, 0.58, 0.34, 0.66]) {
      for (const fx of [0.5, 0.42, 0.58, 0.34, 0.66]) {
        const x = geo.area.left + geo.area.width * fx;
        const y = geo.area.top + geo.area.height * fy;
        taps.push({
          x, y,
          u: (x - geo.canvas.left) / geo.canvas.width,
          v: (y - geo.canvas.top) / geo.canvas.height,
        });
      }
    }
    let pinnedVoxel = null;
    let at = null;
    for (const point of taps) {
      await tap(point.x, point.y);
      await wait(220);
      const s = await state();
      if (s.pick && s.pickPinned) { pinnedVoxel = s.pick; at = point; break; }
    }
    assert(pinnedVoxel, `no tap over the phone 3D area pinned a block (${taps.length} tried)`);
    const marks = await page.evaluate(() => ({
      cells: [...document.querySelectorAll('.pixel[data-pick]')]
        .map((p) => `${p.dataset.view}:${p.dataset.a},${p.dataset.b}`),
      kind: document.querySelector('.pixel[data-pick]')?.dataset.pick ?? null,
      note: document.querySelector('#pick-note')?.textContent ?? '',
    }));
    const [x, y, z] = pinnedVoxel.split(',').map(Number);
    assert.deepEqual([...marks.cells].sort(),
      [`F:${x},${y}`, `T:${x},${z}`, `S:${z},${y}`].sort(),
      'the touch pin did not mark the three author cells');
    assert.equal(marks.kind, 'pinned', 'the touch pin does not look pinned');
    assert(marks.note.includes('已固定'), `the note does not say it is pinned: ${marks.note}`);
    // A phone has no Escape key to offer, so the note must not name one.
    assert(!marks.note.includes('Esc'), `the touch note advertises a key a phone lacks: ${marks.note}`);
    await play.screenshot('r24-touch-pin');

    // Tapping the pinned block again releases it: on a phone there is no Escape.
    await tap(at.x, at.y);
    await wait(300);
    const released = await page.evaluate(() => ({
      cells: document.querySelectorAll('.pixel[data-pick]').length,
      hidden: document.querySelector('#pick-note')?.hidden ?? true,
    }));
    assert.equal(released.cells, 0, 'a second tap did not release the pin');
    assert.equal(released.hidden, true, 'the note outlived the touch pin');
    assert.equal((await state()).pick, null, 'the engine still reports a pinned voxel');

    // Hand the acceptance back the browser it was given: no touch, desktop size.
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
    await page.setViewportSize({ width: 1280, height: 720 });
    await wait(350);
  });

  // R25 — colour-vision assistance. The 3D residents were told apart by colour
  // alone, so the mode has to reach the engine as well as the drawings; a switch
  // that only recoloured the paper would leave the world unreadable. L04 is the
  // page with all three residents, so the trio and the three silhouettes are
  // both observable.
  await play.step('r25-cvd-mode', async () => {
    const page = play.page;
    await switchLevel('04');
    await wait(300);
    await settle();
    const shellFlag = () => page.evaluate(() => document.querySelector('.undrawn-ui').dataset.cvd);
    const accents = () => page.evaluate(() => Object.fromEntries(
      [...document.querySelectorAll('.view-panel')].map((p) => [
        p.dataset.view, p.style.getPropertyValue('--accent').trim().toUpperCase(),
      ]),
    ));
    const dots = () => page.evaluate(() => [...document.querySelectorAll('.resident-dot')]
      .map((d) => getComputedStyle(d).getPropertyValue('--dot').trim().toUpperCase()));
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('undrawn.save.v1') ?? '{}').cvd);

    assert.equal(await shellFlag(), 'false', 'the mode must start off');
    assert.equal((await state()).cvd, false, 'the engine started in the wrong palette');
    const authored = await accents();
    assert.deepEqual(authored, { F: '#B9CBDC', T: '#D8B17B', S: '#C4BDD8' }, 'authored accents changed');
    const before = await state();
    assert.deepEqual(before.residents.map((r) => r.shape), ['cat', 'rabbit', 'bear'],
      'species are indistinguishable in the default palette');
    assert.deepEqual(before.residents.map((r) => r.color), ['#D8B17B', '#80CFD0', '#C4BDD8'],
      'the authored resident colours changed');

    await openMenuSection('settings');
    await page.locator('label:has(#menu-cvd)').click();
    await wait(250);
    assert.equal(await shellFlag(), 'true', 'the switch did not reach the shell');
    assert.equal(await stored(), true, 'the switch was not persisted');
    await click('#menu-back');
    await click('#menu-continue');
    await wait(350);
    await settle();

    const after = await state();
    checkMiniatures(after);
    assert.equal(after.cvd, true, 'the engine never heard about the switch');
    const safe = await accents();
    assert.deepEqual(safe, { F: '#8FC7E8', T: '#E69F00', S: '#CC79A7' }, 'the drawings kept the authored accents');
    // The three safe accents must differ from each other AND from the authored
    // pastels they replace, or the mode would be decoration.
    assert.equal(new Set(Object.values(safe)).size, 3, 'two drawings share a colour');
    for (const view of ['F', 'T', 'S']) assert(safe[view] !== authored[view], `${view} did not change colour`);
    // The residents: a safe trio, and a silhouette each, so greyscale still tells
    // them apart — that was the one channel colour carried on its own.
    assert.deepEqual(after.residents.map((r) => r.color), ['#D55E00', '#0072B2', '#009E73'],
      'the residents kept their pastels');
    assert.deepEqual(after.residents.map((r) => r.shape), ['cat', 'rabbit', 'bear'],
      'switching colour assistance changed resident species');
    assert.deepEqual(await dots(), ['#D55E00', '#0072B2', '#009E73'],
      'the HUD dots disagree with the 3D markers');

    // The hint rings: amber / coral became blue / vermilion, and the sentence
    // that names the cells never depended on hue in the first place.
    await click('#hint-btn');
    await wait(200);
    await click('#hint-btn');
    await wait(200);
    await click('#hint-btn');
    await wait(300);
    const rings = await page.evaluate(() => [...document.querySelectorAll('.pixel[data-hint]')].map((p) => ({
      kind: p.dataset.hint,
      color: getComputedStyle(p).outlineColor,
    })));
    assert(rings.length > 0, 'the third hint press marked no cell');
    for (const ring of rings) {
      const want = ring.kind === 'off' ? 'rgb(213, 94, 0)' : 'rgb(0, 114, 178)';
      assert.equal(ring.color, want, `a ${ring.kind} hint cell is still the authored hue`);
    }
    const sentence = await page.evaluate(() => document.querySelector('#hint').textContent);
    assert(sentence.includes('点亮') || sentence.includes('关闭'), `the answer sentence lost its direction: ${sentence}`);
    await play.screenshot('r25-cvd-mode');

    // Off again: the authored look must come back whole, world included.
    await openMenuSection('settings');
    await page.locator('label:has(#menu-cvd)').click();
    await wait(250);
    await click('#menu-back');
    await click('#menu-continue');
    await wait(350);
    await settle();
    assert.equal(await shellFlag(), 'false', 'the switch did not turn the mode off');
    assert.equal(await stored(), false, 'turning it off was not persisted');
    const off = await state();
    assert.equal(off.cvd, false, 'the engine stayed in the safe palette');
    assert.deepEqual(await accents(), authored, 'the authored accents did not come back');
    assert.deepEqual(off.residents.map((r) => r.color), ['#D8B17B', '#80CFD0', '#C4BDD8'],
      'the residents did not get their colours back');
    assert.deepEqual(off.residents.map((r) => r.shape), ['cat', 'rabbit', 'bear'],
      'palette reset changed resident species');
  });

  // R26 — the opening guide points at the real controls. The first page used to
  // describe the dashed cell and the commit button in a corner card; a player
  // who has never seen the game still had to find them. The coach must ring the
  // cell, then the button, step aside on the first rewrite, and never return.
  await play.step('r26-opening-coach', async () => {
    const page = play.page;
    const coach = () => page.evaluate(() => {
      const node = document.querySelector('#coach');
      const ring = document.querySelector('#coach-ring').getBoundingClientRect();
      const tip = document.querySelector('#coach-tip').getBoundingClientRect();
      const shell = document.querySelector('.undrawn-ui').getBoundingClientRect();
      return {
        hidden: node.hidden,
        step: document.querySelector('#coach-step').textContent.trim(),
        text: document.querySelector('#coach-text').textContent.trim(),
        ring: { left: ring.left, top: ring.top, right: ring.right, bottom: ring.bottom },
        tip: { left: tip.left, top: tip.top, right: tip.right, bottom: tip.bottom },
        shell: { left: shell.left, top: shell.top, right: shell.right, bottom: shell.bottom },
      };
    });
    const rectOf = (selector) => page.evaluate((sel) => {
      const r = document.querySelector(sel).getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }, selector);
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('undrawn.save.v1') ?? '{}').coach);
    const covers = (outer, inner) => outer.left <= inner.left + 1 && outer.top <= inner.top + 1
      && outer.right >= inner.right - 1 && outer.bottom >= inner.bottom - 1;
    const inside = (inner, outer) => inner.left >= outer.left - 1 && inner.top >= outer.top - 1
      && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;
    const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    /** Live controls the tip would sit on (the coach's own button excluded). */
    const coveredControls = (tip) => page.evaluate((tipRect) => {
      const shell = document.querySelector('.undrawn-ui');
      const coach = document.querySelector('#coach');
      return [...shell.querySelectorAll('button')]
        .filter((b) => !coach.contains(b) && !b.disabled)
        .map((b) => {
          const r = b.getBoundingClientRect();
          return {
            name: (b.textContent || b.getAttribute('aria-label') || '').trim().slice(0, 24),
            w: Math.round(Math.min(tipRect.right, r.right) - Math.max(tipRect.left, r.left)),
            h: Math.round(Math.min(tipRect.bottom, r.bottom) - Math.max(tipRect.top, r.top)),
          };
        })
        .filter((o) => o.w > 2 && o.h > 2);
    }, tip);
    /** Put the guide back in front of a player who has not seen it yet. */
    const unseen = async () => {
      await page.evaluate(() => {
        const raw = JSON.parse(localStorage.getItem('undrawn.save.v1') ?? '{}');
        raw.coach = false;
        localStorage.setItem('undrawn.save.v1', JSON.stringify(raw));
      });
      await play.reload();
      await play.waitFor((s) => s && s.levelId === '01', { read: READ, timeoutMs: 30_000 });
      if (await count('#menu-continue:not([disabled])')) {
        await click('#menu-show-campaign');
        await click('#menu-restart');
      } else await click('#menu-start');
      if (await count('#progress-dialog[open]')) await click('#progress-confirm');
      await wait(600);
      await settle();
    };

    await unseen();
    assert.equal(await stored(), false, 'the flag did not go back to unseen');
    const first = await coach();
    assert.equal(first.hidden, false, 'the guide is not pointing at anything');
    assert.equal(await page.evaluate(() => document.querySelector('#guide').getClientRects().length), 0,
      'the overview repeats the opening coach');
    assert.equal(first.step, '1/2', 'the first step is not step 1');
    assert(first.text.includes('F(1,0)'), `the tip does not name the cell: ${first.text}`);
    const cell = await rectOf(pixel('F', 1, 0));
    assert(covers(first.ring, cell), 'the ring is not around the dashed cell');
    assert(inside(first.tip, first.shell), 'the tip fell outside the shell');
    const commitRect = await rectOf('#commit');
    assert(!overlaps(first.tip, commitRect), 'the tip covers the button the next step needs');
    const coveredFirst = await coveredControls(first.tip);
    assert.equal(coveredFirst.length, 0, `the tip sits on live controls: ${JSON.stringify(coveredFirst)}`);
    await play.screenshot('r26-coach-step1');

    await click(pixel('F', 1, 0));
    await play.waitFor((s) => s && s.hasDraftChanges, { read: READ, timeoutMs: 8_000 });
    await wait(250);
    const second = await coach();
    assert.equal(second.hidden, false, 'the guide left before the rewrite');
    assert.equal(second.step, '2/2', 'the second step is not step 2');
    assert(second.text.includes('改写世界'), `the tip does not name the button: ${second.text}`);
    assert(covers(second.ring, await rectOf('#commit')), 'the ring is not around the commit button');
    assert(!overlaps(second.tip, await rectOf('#draft-count')), 'the coach obscures the draft count');
    await play.screenshot('r26-coach-step2');

    await click('#commit');
    await play.waitFor((s) => s && s.complete, { read: READ, timeoutMs: 15_000 });
    await wait(300);
    assert.equal((await coach()).hidden, true, 'the guide outlived the first rewrite');
    assert.equal(await stored(), true, 'finishing the first page did not retire the guide');

    // With the first page cleared, a cold Continue should open the second
    // page. The guide must stay retired on both the menu and the next page.
    await play.reload();
    await play.waitFor((s) => s && s.levelId === '01', { read: READ, timeoutMs: 30_000 });
    await waitForDom(() => document.querySelector('#menu-continue-label')?.textContent.includes('回响'));
    assert((await text('#menu-continue-label')).includes('回响'));
    await play.screenshot('r26-continue-next-page');
    await click('#menu-continue');
    await play.waitFor(s => s.levelId === '02' && !s.complete && s.writes === 0, { read: READ });
    await wait(400);
    await settle();
    assert.equal((await coach()).hidden, true, 'the guide came back after a reload');

    // A phone is where a first-time player most needs the pointer — the rail is
    // narrow enough that the guide card is dropped there — and the tip has to
    // find room in a much shorter dock.
    await page.setViewportSize({ width: 390, height: 844 });
    await wait(400);
    await unseen();
    const phone = await coach();
    assert.equal(phone.hidden, false, 'the guide is missing on a phone');
    assert.equal(phone.step, '1/2', 'the phone guide is not on step 1');
    assert(phone.text.includes('F(1,0)'), `the phone tip does not name the cell: ${phone.text}`);
    assert(inside(phone.tip, phone.shell), 'the phone tip fell outside the shell');
    assert(!overlaps(phone.tip, await rectOf('#commit')), 'the phone tip covers the commit button');
    const coveredPhone = await coveredControls(phone.tip);
    assert.equal(coveredPhone.length, 0, `the phone tip sits on live controls: ${JSON.stringify(coveredPhone)}`);
    await play.screenshot('r26-coach-phone');
    const worldBefore = await rectOf('#world-area');
    const firstCell = pixel('F', 1, 0);
    const cellBefore = await rectOf(firstCell);
    await click(firstCell);
    await play.waitFor(s => s && s.hasDraftChanges, { read: READ });
    await wait(360);
    const nextTip = await coach();
    assert.equal(nextTip.step, '2/2');
    assert(inside(nextTip.tip, nextTip.shell));
    assert(!overlaps(nextTip.tip, await rectOf('#commit')));
    assert(Math.abs((await rectOf('#world-area')).bottom - worldBefore.bottom) < 1, 'first tap moved the world');
    assert(Math.abs((await rectOf(firstCell)).top - cellBefore.top) < 1, 'first tap moved the drawing');
    await play.screenshot('r26-coach-phone-draft');
    await click('#undo');
    await play.waitFor(s => s && !s.hasDraftChanges, { read: READ });
    await waitForDom(() => document.querySelector('#coach-step')?.textContent === '1/2');

    // And a player who does not want it can send it away for good — the
    // dismissal lives in the tip, so it exists at this width too.
    await click('#coach-skip');
    await wait(250);
    assert.equal((await coach()).hidden, true, '「不再提示」 did not hide the guide');
    assert.equal(await stored(), true, '「不再提示」 was not persisted');

    // The reward moment has to exist on a phone too. The strip used to take
    // every pixel the sheet and the dock left, so the closing plate had no room
    // at all and a phone player saw nothing but the dock's 下一关.
    await click(pixel('F', 1, 0));
    await play.waitFor((s) => s && s.hasDraftChanges, { read: READ, timeoutMs: 8_000 });
    await click('#commit');
    await play.waitFor((s) => s && s.complete, { read: READ, timeoutMs: 15_000 });
    await waitForDom(() => document.querySelector('#rail-note')?.dataset.mode !== 'rule', 6_000);
    await wait(600);
    const plate = await page.evaluate(() => {
      const box = (sel) => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height };
      };
      const hook = document.querySelector('#clear-hook');
      return {
        mode: document.querySelector('#rail-note').dataset.mode,
        note: box('#rail-note'),
        card: box('#clear-card'),
        dock: box('.dock'),
        world: box('#world-area'),
        text: document.querySelector('#clear-card').innerText.replace(/\s+/g, ' ').trim(),
        hook: hook.hidden ? '' : hook.textContent.trim(),
        hookBox: hook.hidden ? null : box('#clear-hook'),
      };
    });
    assert.notEqual(plate.mode, 'rule', 'the phone never left the teaching plate');
    assert(plate.card.height >= 80, `the phone closing plate has no room: ${Math.round(plate.card.height)}px`);
    assert(plate.card.top >= plate.note.top - 1 && plate.card.bottom <= plate.note.bottom + 1,
      'the phone closing plate is clipped by its own note');
    assert(plate.card.bottom <= plate.dock.top + 1, 'the phone closing plate runs into the dock');
    assert(plate.text.includes('最优'), `the phone plate hides the par judgement: ${plate.text}`);
    assert(plate.text.includes('改写'), `the phone plate hides the write count: ${plate.text}`);
    assert(plate.text.includes('下一关'), `the phone plate hides the next step: ${plate.text}`);
    // The hook is conditional by design — nothing is offered when there is
    // nothing to gain — but when it IS offered it has to be inside the card.
    if (plate.hook) {
      assert(plate.hookBox.top >= plate.card.top - 1 && plate.hookBox.bottom <= plate.card.bottom + 1,
        `the phone plate clips its hook: ${plate.hook}`);
    }
    assert(plate.world.height >= 180, `the phone strip collapsed to ${Math.round(plate.world.height)}px`);
    await play.screenshot('r26-coach-phone-clear');

    await page.setViewportSize({ width: 1280, height: 720 });
    await wait(400);
    await settle();
  });

  // R27 — restarting clears campaign progress, not settings. The palette and
  // the guide flag used to be rebuilt from emptySave(), so restarting silently
  // switched a colour-vision player's palette back to the authored pastels.
  await play.step('r27-restart-keeps-settings', async () => {
    const page = play.page;
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('undrawn.save.v1') ?? '{}'));
    await openMenuSection('settings');
    await page.locator('label:has(#menu-cvd)').click();
    await click('label:has(#menu-text-size)');
    await wait(250);
    await click('#menu-back');
    await click('#menu-continue');
    await wait(350);
    await settle();
    assert.equal((await state()).cvd, true, 'the palette did not switch on');

    await click('#menu-open');
    const beforeRestart = await saved();
    assert.equal(await page.locator('#menu .menu-card').evaluate((card) => card.scrollTop), 0,
      'reopening the menu left the primary actions above the visible area');
    await click('#menu-show-campaign');
    await click('#menu-restart');
    assert.equal(await count('#progress-dialog[open]'), 1, 'restarting with progress must ask first');
    assert.deepEqual(await saved(), beforeRestart, 'opening restart confirmation changed the save');
    await page.keyboard.press('Escape');
    await waitForDom(() => !document.querySelector('#progress-dialog').open);
    assert.deepEqual(await saved(), beforeRestart, 'Escape changed the campaign');
    await click('#menu-restart');
    await play.screenshot('r27-restart-confirmation');
    await click('#progress-confirm');
    await wait(600);
    await settle();
    const after = await saved();
    assert.equal(after.cvd, true, 'restarting the campaign switched the palette off');
    assert.equal(after.largeText, true, 'restarting the campaign switched large text off');
    assert.deepEqual(after.daily, beforeRestart.daily);
    assert.deepEqual(after.practice, beforeRestart.practice);
    assert.equal(after.coach, true, 'restarting the campaign re-armed the guide');
    assert.equal(after.cleared.length, 0, 'restarting did not clear the campaign');
    assert.equal(after.started, true, 'restarting forgot the player had started');
    const s = await state();
    assert.equal(s.levelId, '01', 'restarting did not return to the first page');
    checkMiniatures(s);
    assert.equal(s.cvd, true, 'the engine lost the palette on restart');

    // Hand the acceptance back the authored palette.
    await openMenuSection('settings');
    await page.locator('label:has(#menu-cvd)').click();
    await click('label:has(#menu-text-size)');
    await wait(250);
    await click('#menu-back');
    await click('#menu-continue');
    await wait(350);
    await settle();
    assert.equal((await state()).cvd, false, 'the palette could not be switched back off');
  });

  // R28 — a phone camera needs all three gestures. Rotate and pinch already
  // worked; pan was mouse-only, so a zoomed-in view could only be spun in
  // place. Two fingers sliding together must move the camera target, and
  // 「复位视角」 must still bring the whole thing back. The engine projection
  // carries the camera, so a gesture that never left the UI cannot pass.
  await play.step('r28-touch-camera', async () => {
    const page = play.page;
    await switchLevel('04');
    await wait(300);
    await page.setViewportSize({ width: 390, height: 844 });
    await wait(400);
    await settle();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    const geo = await page.evaluate(() => {
      const a = document.querySelector('#world-area').getBoundingClientRect();
      return { cx: a.left + a.width / 2, cy: a.top + a.height / 2 };
    });
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: p.id ?? i + 1 })),
    });
    const fingers = (ox, oy, gap) => [{ x: ox - gap / 2, y: oy }, { x: ox + gap / 2, y: oy }];
    /** Two fingers sliding together by (dx, dy): the gap never changes. */
    const slide = async (dx, dy, gap) => {
      await touch('touchStart', fingers(geo.cx, geo.cy, gap));
      for (let i = 1; i <= 6; i += 1) {
        await touch('touchMove', fingers(geo.cx + (dx * i) / 6, geo.cy + (dy * i) / 6, gap));
        await wait(30);
      }
      await touch('touchEnd', []);
      await wait(250);
    };
    /** Two fingers spreading in place: the midpoint never moves. */
    const spread = async (from, to) => {
      await touch('touchStart', fingers(geo.cx, geo.cy, from));
      for (let i = 1; i <= 6; i += 1) {
        await touch('touchMove', fingers(geo.cx, geo.cy, from + ((to - from) * i) / 6));
        await wait(30);
      }
      await touch('touchEnd', []);
      await wait(250);
    };
    const same = (a, b, eps = 0.02) => a.every((v, i) => Math.abs(v - b[i]) <= eps);

    const home = (await state()).camera;
    assert(home && Array.isArray(home.target), 'the projection does not expose the camera');

    // One finger: rotation, and nothing else.
    await touch('touchStart', [{ x: geo.cx, y: geo.cy }]);
    for (let i = 1; i <= 6; i += 1) {
      await touch('touchMove', [{ x: geo.cx + 12 * i, y: geo.cy }]);
      await wait(30);
    }
    await touch('touchEnd', []);
    await wait(250);
    const rotated = (await state()).camera;
    assert(Math.abs(rotated.yaw - home.yaw) > 0.05, `a one-finger drag did not rotate: ${rotated.yaw}`);
    assert(same(rotated.target, home.target), 'a one-finger drag moved the camera target');
    assert.equal(rotated.distance, home.distance, 'a one-finger drag zoomed');

    // Two fingers spreading: zoom, and no pan.
    await spread(60, 150);
    const zoomed = (await state()).camera;
    assert(Math.abs(zoomed.distance - rotated.distance) > 0.05, `a pinch did not zoom: ${zoomed.distance}`);
    assert(same(zoomed.target, rotated.target), 'a symmetric pinch panned the camera');

    // Two fingers sliding together: pan, and nothing else.
    await slide(50, 30, 100);
    const panned = (await state()).camera;
    assert(!same(panned.target, zoomed.target), 'two fingers sliding together did not pan');
    assert.equal(panned.distance, zoomed.distance, 'a pure slide zoomed');
    assert(Math.abs(panned.yaw - zoomed.yaw) < 0.02, 'a pure slide rotated the camera');
    await play.screenshot('r28-touch-camera');

    // And the way back is one button.
    await tool('#cam-reset');
    await wait(400);
    const reset = (await state()).camera;
    assert(same(reset.target, home.target), `「复位视角」 did not restore the target: ${reset.target}`);
    assert(Math.abs(reset.yaw - home.yaw) < 0.02, '「复位视角」 did not restore the heading');
    assert.equal(reset.distance, home.distance, '「复位视角」 did not restore the zoom');

    // Keep the first finger on the glass after a pinch, then orbit.
    // The touch identifier isn't necessarily the pointer id of this finger.
    const pair = fingers(geo.cx, geo.cy, 80);
    await touch('touchStart', pair);
    const wide = fingers(geo.cx, geo.cy, 110);
    await touch('touchMove', wide);
    // CDP's touchEnd names the released contacts, not the survivors.
    await touch('touchEnd', [{ ...wide[1], id: 2 }]);
    for (let i = 1; i <= 4; i++) {
      await touch('touchMove', [{ x: wide[0].x + 14 * i, y: wide[0].y }]);
      await wait(30);
    }
    await touch('touchEnd', []);
    await play.waitFor(s => Math.abs(s.camera.yaw - home.yaw) > .12, { read: READ });
    await play.screenshot('r28-one-finger-after-pinch');
    await click('#compass');
    await play.waitFor(s => s.camera.yaw === home.yaw, { read: READ });

    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await page.setViewportSize({ width: 1280, height: 720 });
    await wait(400);
    await settle();
  });

  // R29 — the phone split. The drawings must stay WHOLE (that is the hard
  // requirement this layout was built around) while the world gets a bigger
  // share, and the player must be able to hand the whole screen to the world
  // for the moments they only read it.
  await play.step('r29-phone-split', async () => {
    const page = play.page;
    await switchLevel('04');
    await wait(300);
    await page.setViewportSize({ width: 390, height: 844 });
    await wait(500);
    await settle();
    const measure = () => page.evaluate(() => {
      const world = document.querySelector('#world-area').getBoundingClientRect();
      const dock = document.querySelector('.dock').getBoundingClientRect();
      const panel = document.querySelector('.view-panel:not([hidden])');
      const grid = panel?.querySelector('.pixel-grid');
      // Rendered cells, not DOM nodes: a drawing that is set aside still has
      // its buttons, it just has no box.
      const cells = grid
        ? [...grid.querySelectorAll('.pixel')].filter((p) => p.getBoundingClientRect().width > 0).length
        : 0;
      const pr = panel?.getBoundingClientRect();
      return {
        vh: window.innerHeight,
        world: { top: world.top, bottom: world.bottom, height: world.height },
        dock: { top: dock.top, bottom: dock.bottom },
        panel: pr ? { top: pr.top, bottom: pr.bottom } : null,
        cells,
        label: document.querySelector('#world-expand').textContent.trim(),
        pressed: document.querySelector('#world-expand').getAttribute('aria-pressed'),
        expandVisible: getComputedStyle(document.querySelector('#world-expand')).display !== 'none',
      };
    });
    /** The whole focused drawing is on screen: every cell rendered, and the
     *  panel sits between the top of the rail and the top of the dock. */
    const frontCells = 5 * 6; // Page 04 is five columns wide and six rows high.
    const sheetWhole = (m) => {
      assert.equal(m.cells, frontCells, `the sheet rendered ${m.cells} cells, expected ${frontCells}`);
      assert(m.panel, 'no drawing panel is showing');
      assert(m.panel.top >= 0, 'the drawing starts above the viewport');
      assert(m.panel.bottom <= m.dock.top + 1, 'the drawing runs under the dock');
      assert(m.dock.bottom <= m.vh + 1, 'the dock runs off the bottom of the screen');
    };

    // Default split: both halves usable, and the world now gets at least half.
    const split = await measure();
    assert(split.expandVisible, 'the expand toggle is missing on a phone');
    assert.equal(split.label, '展开 3D', 'the toggle does not offer to expand');
    assert.equal(split.pressed, 'false', 'the toggle starts pressed');
    sheetWhole(split);
    assert(split.world.height >= split.vh * 0.38,
      `the world got ${Math.round(split.world.height)}px of ${split.vh}px — it should hold a real share`);
    const splitCam = (await state()).camera;
    await play.screenshot('r29-phone-split');

    // Expanded: the world takes the screen, the dock stays, the drawings go.
    await click('#world-expand');
    await wait(500);
    const wide = await measure();
    assert.equal(wide.label, '收起 3D', 'the toggle does not offer to collapse');
    assert.equal(wide.pressed, 'true', 'the toggle did not report its state');
    assert(wide.world.height >= wide.vh * 0.75,
      `expanded, the world got ${Math.round(wide.world.height)}px of ${wide.vh}px`);
    assert.equal(wide.cells, 0, 'the drawings are still rendered while expanded');
    assert(wide.dock.bottom <= wide.vh + 1, 'the dock left the screen while expanded');
    assert(wide.dock.top >= wide.world.bottom - 1, 'the dock overlaps the world');
    // The engine must have re-framed for the taller strip, or the level would
    // still be composed for the strip that is no longer there.
    const wideCam = (await state()).camera;
    assert(wideCam.visibleY > splitCam.visibleY + 0.1,
      `the engine kept the old vertical share: ${splitCam.visibleY} -> ${wideCam.visibleY}`);
    // A phone's field is bound by its WIDTH: at a fixed vertical fov a taller
    // strip is a narrower window, so the camera must not be pushed further away
    // for it — the level has to stay exactly as large on screen.
    assert(wideCam.fitted <= splitCam.fitted + 0.2,
      `the taller strip pushed the camera back: ${splitCam.fitted} -> ${wideCam.fitted}`);
    await play.screenshot('r29-phone-expanded');

    // Collapsed again: the drawings come back whole.
    await click('#world-expand');
    await wait(500);
    const back = await measure();
    assert.equal(back.label, '展开 3D', 'the toggle did not go back');
    sheetWhole(back);
    assert(Math.abs(back.world.height - split.world.height) <= 2, 'the split did not come back');

    // A small phone must not collapse: the world keeps its floor and the
    // drawing keeps every cell — at this size the rail may need a short
    // scroll, which is the trade the floor has always made.
    await page.setViewportSize({ width: 360, height: 640 });
    await wait(700);
    await settle();
    const small = await measure();
    assert(small.world.height >= 170, `the world fell to ${Math.round(small.world.height)}px on a small phone`);
    assert.equal(small.cells, frontCells, 'the small phone dropped cells from the drawing');
    const overflow = await page.evaluate(() => {
      const n = document.querySelector('.sidebar-scroll');
      return n.scrollHeight - n.clientHeight;
    });
    assert(overflow <= 80, `the rail overflows by ${overflow}px on a small phone`);
    const targets = await page.evaluate(() => {
      const box = (id) => document.getElementById(id).getBoundingClientRect();
      return {
        compassBottom: box('compass').bottom,
        progressTop: box('world-mobile-status').top,
        buttons: [...document.querySelectorAll('.dock .controls button:not([hidden]), #world-expand')].map((button) => {
          const rect = button.getBoundingClientRect();
          return { id: button.id, width: rect.width, height: rect.height, right: rect.right };
        }),
      };
    });
    assert(targets.compassBottom <= targets.progressTop, 'the progress badge covers the compass');
    for (const button of targets.buttons) {
      assert(button.width >= 44 && button.height >= 44 && button.right <= 360,
        `small or clipped phone control: ${JSON.stringify(button)}`);
    }
    await play.screenshot('r29-phone-small');

    await page.setViewportSize({ width: 1280, height: 720 });
    await wait(500);
    await settle();
  });

  // R30 — the HUD opens today's page directly from other puzzles. The menu
  // resumes an in-progress daily with its draft intact.
  await play.step('r30-hud-daily', async () => {
    assert.equal(await count('.chapter-group .menu-level'), 25, 'every page belongs to a chapter');
    assert.equal(await count('.chapter-group'), 4, 'the index must retain all four chapters');
    const chip = await text('#daily-open-label');
    assert(chip.includes('今日'), `the HUD daily chip is missing: ${chip}`);
    const done = await play.page.evaluate(() => document.querySelector('#daily-open')?.getAttribute('data-done'));
    assert.equal(done, 'true', 'the chip must report the daily this run already cleared');
    await play.screenshot('r30-hud-daily-chip');

    await click('#daily-open');
    const daily = await play.waitFor((s) => s && /^d\d{8}$/.test(s.levelId), {
      read: READ, timeoutMs: 20_000,
    });
    assert(daily.minWrites >= 2, `the HUD daily is trivial: ${daily.minWrites}`);
    assert(!(await text('#level-title')).includes('d20'), 'the raw daily id leaked into the title');
    await settle();
    await play.screenshot('r30-hud-daily');

    assert.equal(await count('#daily-open[hidden], .level-prev-next[hidden]'), 2,
      'the current daily must hide its duplicate shortcut and the campaign pager');
    const [view, coords] = daily.hint.cells[0].split(':');
    const [a, b] = coords.split(',').map(Number);
    await click(pixel(view, a, b));
    await play.waitFor((s) => s && s.levelId === daily.levelId && s.hasDraftChanges, { read: READ });
    await click('#menu-open');
    assert.equal(await play.page.evaluate(() => document.activeElement.id), 'menu-continue');
    assert.equal(await count('#menu-campaign[hidden], #menu-daily-panel[hidden], #menu-settings-panel[hidden]'), 3);
    await play.screenshot('r30-menu-home');
    await click('#menu-show-daily');
    assert.equal(await text('#menu-daily'), '返回今日一题');
    await click('#menu-daily');
    const again = await state();
    assert.equal(again.levelId, daily.levelId);
    assert.equal(again.writes, daily.writes);
    assert.equal(again.hasDraftChanges, true, 'returning to the daily must keep its draft');
    await play.screenshot('r30-resume-daily-draft');

    // With today's page done, the slot turns into the second attempt while a
    // mark is still on the table: a hinted clear must say so, and pressing it
    // must really restart the page.
    await switchLevel('02');
    await click('#hint-btn');
    await wait(350);
    for (const cells of solutions.find((level) => level.id === '02').phases) await phase(cells);
    const hinted = await state();
    assert.equal(hinted.complete, true, 'the hinted replay did not clear level 02');
    await waitForDom(() => document.querySelector('#rail-note')?.dataset.mode !== 'rule', 6_000);
    await settle();
    const retry = await text('#clear-hook');
    assert(retry.includes('重画'), `a hinted clear must offer a second attempt: ${retry}`);
    await play.screenshot('r30-clear-retry');
    await click('#clear-hook');
    const restarted = await play.waitFor((s) => s && s.levelId === '02' && !s.complete && s.writes === 0, {
      read: READ, timeoutMs: 15_000,
    });
    assert.equal(restarted.writes, 0, 'the retry hook did not restart the page');
    await settle();
  });

  // R31 — the reason to come back: the week behind the daily is visible (two
  // gentle days, three that climb, two that bite), a cleared day keeps its
  // rewrite count, and practice is a fixed daily trio whose next page is one
  // press away on the closing plate.
  await play.step('r31-week-and-daily-trio', async () => {
    await openMenuSection('daily');
    assert.equal(await count('.week-day'), 7, 'the week strip must show seven days');
    const week = await play.page.evaluate(() => [...document.querySelectorAll('.week-day')].map((n) => ({
      tier: n.dataset.tier ?? '', state: n.dataset.state ?? '', today: n.dataset.today ?? '',
      text: n.textContent ?? '', date: n.title.slice(0, 10),
    })));
    assert.deepEqual(week.map((d) => d.tier), ['easy', 'easy', 'medium', 'medium', 'medium', 'hard', 'hard'],
      `the weekly difficulty arc changed: ${week.map((d) => d.tier).join(',')}`);
    assert.equal(week.filter((d) => d.today === 'true').length, 1, 'exactly one cell must be today');
    const todayCell = week.find((d) => d.today === 'true');
    assert.equal(todayCell.state, 'done', `today's cell must record the daily this run cleared: ${JSON.stringify(todayCell)}`);
    assert(todayCell.text.includes('步'), `a cleared day must show its rewrite count: ${todayCell.text}`);
    const summary = await text('#menu-week-summary');
    assert(summary.includes('周目标') && summary.includes('1/5'), `the week summary must count the cleared day against the flexible goal: ${summary}`);
    assert(summary.includes('漏一两天'), `the week summary must explain the flexible goal: ${summary}`);
    const theme = (await text('#menu-daily-label')).match(/相位回响|高低之间/)?.[0];
    assert(theme, 'the daily entry is missing its spatial theme');
    const mondayThemes = todayCell.date >= '2026-12-14';
    assert.equal(summary.includes(theme), mondayThemes,
      `the week summary should show one theme only for a uniform week: ${summary}`);
    const before = await text('#menu-practice-label');
    assert(before.includes('今日三题') && before.includes('0/3'), `the trio must start the day at zero: ${before}`);
    await play.screenshot('r31-menu-week');

    // Today's three pages are fixed, so each press opens the page that page of
    // the trio belongs to, and the plate hands the next one over.
    const ids = [];
    const tiers = ['e', 'm', 'h'];
    for (let page = 0; page < 3; page += 1) {
      if (page === 0) {
        await click('#menu-practice-easy');
      } else {
        const hook = await text('#clear-hook');
        assert(hook.includes('下一题'), `the plate must offer the next trio page: ${hook}`);
        await click('#clear-hook');
      }
      const opened = await play.waitFor((st) => st && new RegExp(`^p\\d{1,4}${tiers[page]}$`).test(st.levelId), {
        read: READ, timeoutMs: 20_000,
      });
      ids.push(opened.levelId);
      assert((await text('#level-title')).includes('练习'), 'the practice page must name itself');
      assert.equal(await play.page.evaluate(() => document.querySelector('#clear-share')?.hidden ?? true), true,
        'a practice page must not offer the daily share card');
      await settle();
      for (let i = 0; i < 12; i += 1) {
        const st = await state();
        if (st.complete) break;
        assert(st.hint && st.hint.cells.length > 0, `the trio page offered no hint at rewrite ${i}`);
        for (const cell of st.hint.cells) {
          const [view, coords, want] = cell.split(':');
          const [a, b] = coords.split(',').map(Number);
          const isOn = await play.page.evaluate(
            (sel) => document.querySelector(sel)?.classList.contains('on') ?? false,
            pixel(view, a, b),
          );
          if (isOn !== (want === 'on')) await toggle(view, a, b);
        }
        await commit();
      }
      const done = await state();
      assert.equal(done.complete, true, `following the hints did not solve trio page ${page + 1}`);
      const next = await text('#clear-next');
      const left = 2 - page;
      assert(next.includes(left === 0 ? '今日三题已完成' : `今日三题还差 ${left} 题`),
        `the closing plate must count the trio: ${next}`);
      await settle();
      await play.screenshot(`r31-trio-${page + 1}`);
    }
    assert.equal(new Set(ids).size, 3, `the trio must be three different pages: ${ids.join(',')}`);
    const kind = await play.page.evaluate(() => document.querySelector('#clear-hook')?.dataset.kind ?? '');
    assert(kind !== 'trio', `a finished trio must not hand out another page: ${kind}`);

    await openMenuSection('daily');
    const after = await text('#menu-practice-label');
    assert(after.includes('3/3') && after.includes('已完成'), `the menu must report the finished trio: ${after}`);
    assert.equal(await count('.menu-practice button.done'), 3, 'all three trio buttons must carry their mark');
    await play.screenshot('r31-menu-trio-done');
    // The same press gives the same page: today's trio is fixed, not random.
    await click('#menu-practice-easy');
    const again = await play.waitFor((st) => st && st.levelId === ids[0] && !st.complete, {
      read: READ, timeoutMs: 20_000,
    });
    assert.equal(again.levelId, ids[0], 'the trio page must be the same page all day');
    await settle();
  });

  // R32 — the daily's reward moment is also the moment to tell someone: the
  // plate offers the result as text, and the text never carries the drawing.
  await play.step('r32-daily-share', async () => {
    await click('#daily-open');
    const daily = await play.waitFor((s) => s && /^d\d{8}$/.test(s.levelId), {
      read: READ, timeoutMs: 20_000,
    });
    await settle();
    for (let i = 0; i < 12; i += 1) {
      const st = await state();
      if (st.complete) break;
      assert(st.hint && st.hint.cells.length > 0, `the daily offered no hint at rewrite ${i}`);
      for (const cell of st.hint.cells) {
        const [view, coords, want] = cell.split(':');
        const [a, b] = coords.split(',').map(Number);
        const isOn = await play.page.evaluate(
          (sel) => document.querySelector(sel)?.classList.contains('on') ?? false,
          pixel(view, a, b),
        );
        if (isOn !== (want === 'on')) await toggle(view, a, b);
      }
      await commit();
    }
    const done = await state();
    assert.equal(done.complete, true, 'the daily replay did not clear');
    await waitForDom(() => document.querySelector('#rail-note')?.dataset.mode !== 'rule', 6_000);
    await settle();
    assert.equal(await play.page.evaluate(() => document.querySelector('#clear-share')?.hidden ?? true), false,
      'the daily plate must offer the share card');
    const card = await play.page.evaluate(() => document.querySelector('#clear-share')?.dataset.text ?? '');
    const date = `${daily.levelId.slice(1, 5)}-${daily.levelId.slice(5, 7)}-${daily.levelId.slice(7, 9)}`;
    assert(card.includes(date), `the share card must name the day: ${card}`);
    assert(card.includes(`${done.writes}/${done.minWrites} 步`), `the share card must state the result: ${card}`);
    assert(card.includes('无提示'), `an unhinted run must say so: ${card}`);
    assert(card.includes('连续'), `the share card must state the streak: ${card}`);
    assert(card.includes('■'), `the share card must carry its mark row: ${card}`);
    assert(!card.includes('F(') && !card.includes('T(') && !card.includes('S('),
      `the share card must not spoil the drawing: ${card}`);
    await play.screenshot('r32-share-card');
    await click('#clear-share');
    await wait(400);
    const label = await text('#clear-share');
    assert(label.includes('已复制') || label.includes('复制失败'), `the share button must report the copy: ${label}`);
    const toast = await text('#message');
    assert(toast.includes('复制') || toast.includes('截图'), `the copy must be reported: ${toast}`);
    await play.screenshot('r32-share-copied');
    await play.page.setViewportSize({ width: 360, height: 640 });
    await settle();
    await play.page.locator('#clear-share').scrollIntoViewIfNeeded();
    assert(await play.page.evaluate(() => {
      if (document.querySelector('#clear-hook').getClientRects().length) return false;
      const button = document.querySelector('#clear-share');
      const rect = button.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && button.contains(
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), 'the small phone result hides its share button');
    assert(await play.page.evaluate(() => {
      const toast = document.querySelector('#message').getBoundingClientRect();
      const expand = document.querySelector('#world-expand').getBoundingClientRect();
      return toast.width <= 1 || toast.bottom <= expand.top;
    }), 'copy status obscures the camera controls');
    await play.screenshot('r32-phone-share');
    for (const [width, height] of [[320, 568], [568, 320]]) {
      await play.page.setViewportSize({ width, height });
      await settle();
      await click('#tab-T');
      await settle();
      const info = await play.page.evaluate(() => {
        const box = sel => document.querySelector(sel).getBoundingClientRect();
        const scroll = document.querySelector('.sidebar-scroll');
        return {
          overflow: scroll.scrollHeight - scroll.clientHeight,
          space: box('.dock').top - box('#clear-card').bottom,
          gap: box('#clear-card').top - box('#sheet-T').bottom,
          world: box('#world-area').height,
          orientation: document.querySelector('#mobile-view-tabs').getAttribute('aria-orientation'),
        };
      });
      assert(info.overflow <= 1 && info.space >= 0 && info.gap >= 0, JSON.stringify(info));
      assert(info.world >= 158, JSON.stringify(info));
      assert.equal(info.orientation, width === 568 ? 'vertical' : 'horizontal');
      await play.screenshot('r32-daily-' + width);
    }
    await play.page.locator('#tab-T').focus();
    await play.page.keyboard.press('ArrowUp');
    assert.equal(await play.page.locator('#tab-F').getAttribute('aria-selected'), 'true');
    await play.page.setViewportSize({ width: 1280, height: 720 });
    await settle();
  });

  // R33 — the week and the mend cannot be reached in one sitting, so this step
  // seeds the history a player would have and then clears today's page for
  // real: the mend must bridge yesterday, the week must close, and the medal
  // must appear.
  await play.step('r33-week-full-and-mend', async () => {
    const seed = await play.page.evaluate(() => {
      const pad = (n) => String(n).padStart(2, '0');
      const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const monday = new Date(today);
      monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
      const week = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        return key(d);
      });
      const yesterday = new Date(today);
      yesterday.setDate(today.getDate() - 1);
      const twoAgo = new Date(today);
      twoAgo.setDate(today.getDate() - 2);
      const log = {};
      for (const day of week) if (day !== key(today) && day !== key(yesterday)) log[day] = 3;
      localStorage.setItem('undrawn.save.v1', JSON.stringify({
        version: 4, levelId: '01', best: {}, cleared: [], flawless: [], muted: false, cvd: false,
        coach: true, started: true,
        daily: { lastDate: key(twoAgo), streak: 5, bestStreak: 5, log, fullWeeks: [], mended: [] },
        practice: { solved: 0, optimal: 0, recent: [], trioDate: '', trioDone: {} },
      }));
      return { today: key(today), yesterday: key(yesterday), week, mendedInWeek: week.includes(key(yesterday)) };
    });
    await play.reload();
    await play.waitFor((s) => s && s.levelId === '01', { read: READ, timeoutMs: 30_000 });
    const menuHidden = await play.page.evaluate(() => document.querySelector('#menu')?.hidden ?? true);
    if (!menuHidden) {
      await click('#menu-show-daily');
      await click('#menu-daily');
    } else {
      await click('#daily-open');
    }
    const daily = await play.waitFor((s) => s && /^d\d{8}$/.test(s.levelId), {
      read: READ, timeoutMs: 20_000,
    });
    await settle();
    for (let i = 0; i < 12; i += 1) {
      const st = await state();
      if (st.complete) break;
      assert(st.hint && st.hint.cells.length > 0, `the seeded daily offered no hint at rewrite ${i}`);
      for (const cell of st.hint.cells) {
        const [view, coords, want] = cell.split(':');
        const [a, b] = coords.split(',').map(Number);
        const isOn = await play.page.evaluate(
          (sel) => document.querySelector(sel)?.classList.contains('on') ?? false,
          pixel(view, a, b),
        );
        if (isOn !== (want === 'on')) await toggle(view, a, b);
      }
      await commit();
    }
    const done = await state();
    assert.equal(done.complete, true, 'the seeded daily did not clear');
    await waitForDom(() => document.querySelector('#rail-note')?.dataset.mode !== 'rule', 6_000);
    await settle();
    const next = await text('#clear-next');
    assert(next.includes('补签卡补上了昨天'), `the plate must report the mend: ${next}`);
    assert(next.includes('本周七题全部完成'), `the plate must close the week: ${next}`);
    await play.screenshot('r33-week-closed');

    await openMenuSection('daily');
    const summary = await text('#menu-week-summary');
    assert(summary.includes('本周七题全勤'), `the menu must close the week: ${summary}`);
    const states = await play.page.evaluate(() => [...document.querySelectorAll('.week-day')]
      .map((n) => n.dataset.state ?? ''));
    assert.equal(states.length, 7, 'the strip must still show seven days');
    assert(!states.includes('missed') && !states.includes('future'), `every day of the week must be covered: ${states}`);
    if (seed.mendedInWeek) {
      assert(states.includes('mended'), `the bridged day must be marked as mended: ${states}`);
    }
    await play.screenshot('r33-menu-full-week');
    // End the run on a playable world.
    await click('#menu-practice-easy');
    await play.waitFor((s) => s && /^p\d{1,4}e$/.test(s.levelId) && !s.complete, {
      read: READ, timeoutMs: 20_000,
    });
    await settle();
  });

  // R34 — emulate tab visibility during a rewrite. The engine,
  // audio, input guards and the visible pause veil must agree.
  await play.step('r34-background-pause', async () => {
    const page = play.page;
    const before = await state();
    assert(!before.complete, 'the pause step needs a page that is not cleared yet');
    assert(before.hint && before.hint.cells.length > 0, 'the pause step needs a hinted rewrite');
    for (const cell of before.hint.cells) {
      const [view, coords, want] = cell.split(':');
      const [a, b] = coords.split(',').map(Number);
      const isOn = await page.evaluate(
        (sel) => document.querySelector(sel)?.classList.contains('on') ?? false,
        pixel(view, a, b),
      );
      if (isOn !== (want === 'on')) await toggle(view, a, b);
    }
    // Commit and freeze the world in the same breath: the rewrite is posted
    // first, the pause right after it, so the freeze lands mid-animation
    // instead of racing a finished one.
    await click('#commit');
    // pagehide is a navigation and retires the owner. Simulate the read-only
    // visibility signal instead, restoring the browser getter after this step.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const frozen = await state();
    assert.notEqual(frozen.animation, 'settled', 'the pause must land while the world is still animating');
    assert.equal(frozen.writes, before.writes + 1, 'the rewrite posted before the pause must still land');
    await wait(700);
    const still = await state();
    assert.equal(still.animation, frozen.animation, 'the animation advanced while the game was paused');
    assert.equal(still.animationTime, frozen.animationTime, 'the animation clock ran while the game was paused');
    assert.deepEqual(still.presentation.figures, frozen.presentation.figures, 'resident joints moved while paused');
    assert.equal(still.writes, frozen.writes, 'the world was rewritten while the game was paused');

    // Input is dropped: the keyboard reaches the page, the game ignores it.
    await page.keyboard.press('Enter');
    await page.keyboard.press('r');
    await page.keyboard.press('ArrowLeft');
    await wait(300);
    const afterKeys = await state();
    assert.equal(afterKeys.writes, frozen.writes, 'a key rewrote the world while paused');
    assert.equal(afterKeys.hasDraftChanges, frozen.hasDraftChanges, 'a key changed the draft while paused');
    assert.deepEqual(afterKeys.camera, frozen.camera, 'a key turned the camera while paused');

    // And the pointer cannot reach a control at all: the veil is on top.
    const hit = await page.evaluate(() => {
      const btn = document.querySelector('#commit');
      const r = btn.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        veil: !!top?.closest('#pause-veil'),
        hidden: document.querySelector('#pause-veil')?.hidden ?? true,
        flag: document.querySelector('.undrawn-ui')?.dataset.paused ?? '',
      };
    });
    assert.equal(hit.hidden, false, 'the pause veil is not shown');
    assert.equal(hit.veil, true, 'the pause veil does not cover the controls');
    assert.equal(hit.flag, '1', 'the shell does not report the paused state');
    const veilText = await text('#pause-veil');
    assert(veilText.includes('已暂停'), `the veil must say the game is paused: ${veilText}`);
    await play.screenshot('r34-paused');

    await page.evaluate(() => {
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const resumed = await play.waitFor((s) => s && s.animation === 'settled', {
      read: READ, timeoutMs: 12_000,
    });
    assert.equal(resumed.writes, frozen.writes, 'the resume changed the world');
    const gone = await page.evaluate(() => document.querySelector('#pause-veil')?.hidden ?? false);
    assert.equal(gone, true, 'the veil outlived the resume');
    // Input flows again: one camera step is enough to prove the guard lifted.
    await page.keyboard.press('ArrowLeft');
    const turned = await play.waitFor((s) => s && s.camera.yaw !== frozen.camera.yaw, {
      read: READ, timeoutMs: 6_000,
    });
    assert.notEqual(turned.camera.yaw, frozen.camera.yaw, 'input did not come back after the resume');
    await settle();
    await play.screenshot('r34-resumed');
  });

  // R35 — the platform's responsive probe measures the game document at its
  // viewport presets and fails on any overflow, so the same measurement runs
  // here. 1024x768 is the one preset the rest of the playthrough never visits.
  await play.step('r35-viewport-no-overflow', async () => {
    const page = play.page;
    const sizes = [
      { name: 'desktop-16-9', width: 1280, height: 720 },
      { name: 'classic-4-3', width: 1024, height: 768 },
      { name: 'mobile-portrait', width: 390, height: 844 },
    ];
    for (const size of sizes) {
      await page.setViewportSize({ width: size.width, height: size.height });
      // Two frames for the layout pass, then the numbers the host reads.
      const metrics = await page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const root = document.documentElement;
        const body = document.body;
        const clientWidth = Math.max(root.clientWidth, body.clientWidth, window.innerWidth);
        const clientHeight = Math.max(root.clientHeight, body.clientHeight, window.innerHeight);
        const commit = document.querySelector('.controls .primary:not([hidden])').getBoundingClientRect();
        const world = document.querySelector('#world-area').getBoundingClientRect();
        const panels = [...document.querySelectorAll('#views .view-panel')]
          .filter((p) => p.getBoundingClientRect().width > 0).length;
        return {
          overflowX: Math.max(root.scrollWidth, body.scrollWidth) - clientWidth,
          overflowY: Math.max(root.scrollHeight, body.scrollHeight) - clientHeight,
          commitInside: commit.left >= 0 && commit.right <= window.innerWidth + 1
            && commit.top >= 0 && commit.bottom <= window.innerHeight + 1,
          world: Math.round(world.width) * Math.round(world.height),
          panels,
        };
      });
      assert(metrics.overflowX <= 1 && metrics.overflowY <= 1,
        `the document overflows at ${size.width}x${size.height}: ${JSON.stringify(metrics)}`);
      assert.equal(metrics.commitInside, true, `the commit button is off-screen at ${size.width}x${size.height}`);
      assert(metrics.world > 0, `the 3D strip collapsed at ${size.width}x${size.height}`);
      assert(metrics.panels >= 1, `no drawing is laid out at ${size.width}x${size.height}`);
      if (size.name === 'classic-4-3') {
        await settle();
        await play.screenshot('r35-classic-4-3');
      }
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await settle();
  });

  // R36 — performance is measured, not assumed. This is the owner browser used
  // by the official playthrough, so the numbers describe the delivered runtime.
  let performanceReport;
  await play.step('r36-performance-budget', async () => {
    const page = play.page;
    const report = await page.evaluate(async () => {
      const nav = performance.getEntriesByType('navigation')[0];
      const resources = performance.getEntriesByType('resource');
      const longTasks = [];
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTasks.push(Math.round(entry.duration));
      });
      try { observer.observe({ type: 'longtask', buffered: true }); } catch { /* unsupported browser */ }
      const frames = [];
      let previous = performance.now();
      await new Promise((resolve) => {
        const tick = (now) => {
          frames.push(now - previous);
          previous = now;
          if (frames.length >= 90) resolve(); else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      observer.disconnect();
      const sorted = [...frames].sort((a, b) => a - b);
      const canvas = document.querySelector('#app-shell > canvas');
      const rect = canvas?.getBoundingClientRect();
      return {
        domReadyMs: nav ? Math.round(nav.domContentLoadedEventEnd) : Math.round(performance.now()),
        loadMs: nav ? Math.round(nav.loadEventEnd) : 0,
        transferBytes: resources.reduce((sum, entry) => sum + (entry.transferSize || 0), 0),
        largestResourceBytes: Math.max(0, ...resources.map((entry) => entry.transferSize || 0)),
        longTasks,
        frameAvgMs: Math.round((frames.reduce((a, b) => a + b, 0) / frames.length) * 10) / 10,
        frameP95Ms: Math.round(sorted[Math.floor(sorted.length * 0.95)] * 10) / 10,
        canvasDensity: canvas && rect?.width ? Math.round((canvas.width / rect.width) * 100) / 100 : 0,
        bootLoadingHidden: document.querySelector('#boot-loading')?.hidden ?? false,
      };
    });
    assert(report.domReadyMs < 15_000, `first interactive frame is too slow: ${report.domReadyMs}ms`);
    assert(report.frameP95Ms < 100, `frame pacing p95 is too high: ${report.frameP95Ms}ms`);
    assert(Math.max(0, ...report.longTasks) < 1_000, `a main-thread task blocked for ${Math.max(0, ...report.longTasks)}ms`);
    assert(report.canvasDensity >= 1, `the 3D canvas is below CSS-pixel density: ${report.canvasDensity}`);
    assert.equal(report.bootLoadingHidden, true, 'the loading curtain outlived the first world');
    performanceReport = report;
    await play.screenshot('r36-performance');
  });

  // R37 — the new draft tools, real upper-floor chapter, readable mode and
  // clickable daily archive are exercised as player-facing interactions.
  await play.step('r37-depth-and-accessibility', async () => {
    await switchLevel('03');
    await click(pixel('F', 2, 0));
    await waitForDom(() => !document.querySelector('#draft-tools')?.hidden);
    assert((await text('#draft-count')).includes('1 格'), 'the draft counter did not report one edit');
    await click('#undo');
    await play.waitFor((s) => s && !s.hasDraftChanges, { read: READ, timeoutMs: 6_000 });
    await click(pixel('F', 2, 0));
    await click(pixel('S', 0, 0));
    await play.waitFor(s => s.draftEditCount === 2, { read: READ });
    await click('#rule-toggle');
    await play.page.locator('#shortcut-detail summary').focus();
    await play.page.keyboard.press('Enter');
    assert.equal((await state()).writes, 0, 'reading controls committed a draft');
    await play.page.keyboard.press('Escape');
    assert.equal(await play.page.evaluate(() => document.activeElement.id), 'rule-toggle');
    await play.page.keyboard.press('Control+z');
    const partial = await play.waitFor(s => s.draftEditCount === 1, { read: READ });
    assert.equal(partial.writes, 0);
    await play.screenshot('r37-keyboard-undo');
    await tool('#draft-clear');
    await play.waitFor((s) => s && !s.hasDraftChanges, { read: READ, timeoutMs: 6_000 });
    await play.screenshot('r37-draft-tools');
    await click('#hint-btn');
    await waitForDom(() => document.querySelector('#hint-btn').textContent.includes('1/3'));
    await tool('#reset');
    await waitForDom(() => document.querySelector('#hint-btn').textContent === '提示');
    assert.equal(await count('#views [data-hint]'), 0, 'reset retained a hint from the previous attempt');
    await play.screenshot('r37-reset-hint');

    await switchLevel('16');
    assert.equal(await count(pixel('F', 1, 2)), 1, 'the upper-floor editable cell is missing');
    await click(pixel('F', 1, 2));
    await click(pixel('F', 2, 2));
    await click(pixel('F', 1, 3));
    await play.waitFor(s => s.draftEditCount === 3 && s.reach[0].steps === 0, { read: READ });
    await play.screenshot('r37-headroom-blocked');
    await click(pixel('F', 1, 3));
    await play.waitFor(s => s.draftEditCount === 2 && s.reach[0].steps === 3, { read: READ });
    await commit();
    const raised = await play.waitFor((s) => s && s.complete, { read: READ, timeoutMs: 10_000 });
    assert.equal(raised.levelId, '16');
    await settle();
    await play.screenshot('r37-upper-floor');

    await openMenuSection('settings');
    await click('label:has(#menu-text-size)');
    assert.equal(await play.page.evaluate(() => document.querySelector('.undrawn-ui')?.dataset.largeText), 'true');
    await click('label:has(#menu-text-size)');
    await click('#menu-back');
    await click('#menu-show-daily');
    assert.equal(await count('#menu-archive[open]'), 0);
    await click('#menu-archive summary');
    assert.equal(await count('#menu-archive-list button'), 14, 'the daily archive does not expose fourteen days');
    await play.screenshot('r37-menu-archive');
    await click('#menu-back');
    await click('#menu-continue');
    await waitForDom(() => document.querySelector('#menu')?.hidden === true);
  });

  // R38 — a shared daily link opens the exact same generated page without a
  // menu detour and without trusting any client-supplied solution data.
  await play.step('r38-shared-challenge', async () => {
    const dateKey = await play.page.evaluate(() => {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    });
    const id = `d${dateKey.replace(/-/g, '')}`;
    const base = new URL(play.page.url());
    base.search = '';
    base.searchParams.set('challenge', id);
    await play.page.goto(base.toString(), { waitUntil: 'domcontentloaded' });
    // Navigation destroys the old realm. Wait for the new boot curtain to
    // close before asking the play helper for a projection that now exists.
    await waitForDom(() => document.querySelector('#boot-loading')?.hidden === true, 30_000);
    const shared = await play.waitFor((s) => s && s.levelId === id, { read: READ, timeoutMs: 30_000 });
    assert.equal(shared.levelId, id);
    assert.equal(await play.page.evaluate(() => document.querySelector('#menu')?.hidden ?? true), true);
    await settle();
    await play.screenshot('r38-shared-challenge');
  });

  await play.step('r39-safe-clear-and-small-layout', async () => {
    const page = play.page;
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('undrawn.save.v1') ?? '{}'));
    const challengeLink = new URL(page.url()).searchParams.get('challenge');
    assert(challengeLink, 'the clear test must begin on a shared daily link');
    await openMenuSection('settings');
    await click('label:has(#menu-text-size)');
    const before = await stored();
    assert(Object.keys(before.best).length > 0, 'the clear test requires real recorded progress');
    await click('#menu-levels');

    for (const [width, height] of [[320, 568], [360, 640], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await settle();
      const fits = await page.evaluate(() => [...document.querySelectorAll('.dock .controls button:not([hidden])')].every((button) => {
        const box = button.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(button);
        const label = range.getBoundingClientRect();
        return box.width >= 44 && box.height >= 44 && box.right <= innerWidth + 1
          && label.left >= box.left - 1 && label.right <= box.right + 1 && label.bottom <= box.bottom + 1;
      }));
      assert(fits, `large text clips a control at ${width}×${height}`);
      assert.equal(await page.evaluate(() => {
        const row = [...document.querySelectorAll('.controls button:not([hidden])')];
        return row.map(b => b.id).join(',') === 'commit,undo,hint-btn,more' && new Set(row.map(b => b.offsetTop)).size === 1;
      }), true, 'the editing toolbar must fit on one row');
    }
    await play.screenshot('r39-large-text-controls');
    await page.setViewportSize({ width: 320, height: 568 });
    await openMenuSection('daily');
    await click('#menu-archive summary');
    const archiveFits = await page.evaluate(() => [...document.querySelectorAll('#menu-archive-list button')].every((button) => {
      const box = button.getBoundingClientRect();
      return box.width >= 44 && box.height >= 44 && button.scrollWidth <= button.clientWidth;
    }));
    assert(archiveFits, 'the daily archive crams dates together on a small phone');
    await play.screenshot('r39-small-archive');
    await click('#menu-back');
    await click('#menu-show-settings');
    await click('#menu-reset');
    assert.equal(await count('#progress-dialog[open]'), 1);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'progress-cancel');
    const dialogFits = await page.evaluate(() => {
      const dialog = document.querySelector('#progress-dialog');
      const box = dialog.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight
        && dialog.scrollWidth <= dialog.clientWidth;
    });
    assert(dialogFits, 'the confirmation exceeds the small phone viewport');
    await play.screenshot('r39-clear-confirmation');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'progress-confirm');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'progress-cancel');
    await page.keyboard.press('Enter');
    await waitForDom(() => document.activeElement.id === 'menu-reset');
    assert.deepEqual(await stored(), before, 'cancelling changed the save');
    assert.equal(new URL(page.url()).searchParams.get('challenge'), challengeLink, 'cancelling changed the challenge link');

    await click('#menu-reset');
    await click('#progress-confirm');
    await play.waitFor((s) => s?.levelId === '01' && !s.complete, { read: READ, timeoutMs: 15_000 });
    const after = await stored();
    assert.equal(after.started, false);
    assert.deepEqual(after.cleared, []);
    assert.deepEqual(after.daily.log, {});
    assert.equal(after.practice.solved, 0);
    assert.equal(after.largeText, true);
    assert.equal(new URL(page.url()).searchParams.has('challenge'), false, 'the cleared session still links to the old challenge');
    assert.equal(await count('#menu-continue[disabled], #menu-levels[disabled]'), 2);

    await click('label:has(#menu-text-size)');
    await play.reload();
    await play.waitFor((s) => s?.levelId === '01' && !s.complete, { read: READ, timeoutMs: 30_000 });
    const reloaded = await stored();
    assert.deepEqual(reloaded.cleared, []);
    assert.equal(reloaded.largeText, false, 'settings did not persist after clearing progress');
    await click('#menu-start');
    await settle();
    await play.screenshot('r39-cleared-reload');
    await page.setViewportSize({ width: 1280, height: 720 });
    await settle();
  });

  // R40 — reaching the final page by free selection must not fabricate a
  // full campaign. The proposed action actually goes to the missing page.
  await play.step('r40-out-of-order-finale', async () => {
    await switchLevel('25');
    await settle();
    const final = solutions.find((level) => level.id === '25');
    for (const cells of final.phases) await phase(cells);
    await waitForDom(() => document.querySelector('#next')?.hidden === false);
    const result = await state();
    assert(result.complete && result.levelId === '25' && result.writes === final.writes);
    assert.equal(await count('#ending-screen[hidden]'), 1);
    assert.equal(await text('#next'), '去第01关');
    assert((await text('#clear-next')).includes('尚未通关 · 01'));
    await play.screenshot('r40-missing-pages');
    await click('#next');
    await play.waitFor((s) => s?.levelId === '01' && !s.complete, { read: READ, timeoutMs: 15_000 });
    await settle();
    await play.screenshot('r40-return-first-missing');
  });

  // R41 — the last page used to hide the side drawing under the dock in
  // landscape. Move through all three sheets, including the tall plan.
  await play.step('r41-landscape-drawings', async () => {
    const page = play.page;
    await switchLevel('25');
    await settle();
    await page.setViewportSize({ width: 844, height: 390 });
    await settle();
    await click('#hint-btn');
    await waitForDom(() => !!document.querySelector('#mobile-view-tabs [data-hint]'));
    assert(await count('#mobile-view-tabs [data-hint]') > 0, 'the hint did not identify a drawing');
    for (const view of ['F', 'T', 'S']) {
      await click(`#mobile-view-tabs [data-view="${view}"]`);
      await settle();
      const sheet = await page.evaluate(() => {
        const panel = document.querySelector('.view-panel:not([hidden])');
        const box = panel.getBoundingClientRect();
        return {
          view: panel.dataset.view, cells: panel.querySelectorAll('.pixel').length,
          clear: box.top >= document.querySelector('#mobile-view-tabs').getBoundingClientRect().bottom - 1
            && box.bottom <= document.querySelector('.dock').getBoundingClientRect().top + 1,
        };
      });
      assert.equal(sheet.view, view);
      assert.equal(sheet.cells, view === 'T' ? 49 : 28);
      assert(sheet.clear, `landscape clips ${view}`);
      await play.screenshot(`r41-landscape-${view.toLowerCase()}`);
    }
    await switchLevel('01');
    await settle();
    assert.equal(await count('.view-panel[data-view="F"]:not([hidden])'), 1);
    await page.setViewportSize({ width: 1280, height: 720 });
    await settle();
  });

  // R42 — a practice selected twice retains its draft. An archive page's
  // follow-up uses the difficulty of that day, including across weekends.
  await play.step('r42-practice-and-archive', async () => {
    await openMenuSection('daily');
    await click('#menu-practice-easy');
    const first = await play.waitFor(s => s?.levelId.startsWith('p'), { read: READ });
    await settle();
    await click('.pixel.editable');
    await play.waitFor(s => s?.hasDraftChanges, { read: READ });
    await openMenuSection('daily');
    await click('#menu-practice-easy');
    await settle();
    const resumed = await state();
    assert.equal(resumed.levelId, first.levelId);
    assert(resumed.hasDraftChanges);
    await play.screenshot('r42-practice-resumed');
    await openMenuSection('daily');
    await click('#menu-archive summary');
    const past = await play.page.evaluate(() => {
      const now = document.querySelector('.week-day[data-today="true"]').dataset.tier;
      const buttons = [...document.querySelectorAll('#menu-archive-list button')];
      const tiers = { '入门': 'e', '进阶': 'm', '烧脑': 'h' };
      const index = buttons.findIndex(b => tiers[b.title.split(' · ')[1]] !== now[0]);
      const [date, label] = buttons[index].title.split(' · ');
      return { index, id: 'd' + date.replaceAll('-', ''), tier: tiers[label] };
    });
    await click(`#menu-archive-list button:nth-child(${past.index + 1})`);
    await play.waitFor(s => s?.levelId === past.id, { read: READ });
    await settle();
    await click('#practice-next');
    const practice = await play.waitFor(s => s?.levelId.startsWith('p'), { read: READ });
    assert.equal(practice.levelId.at(-1), past.tier);
    await settle();
    await play.screenshot('r42-practice-same-difficulty');
  });

  // R43 — different idle gestures on a shared clock with no logical move.
  await play.step('r43-animal-gestures', async () => {
    await switchLevel('04');
    await settle();
    const initial = await state();
    checkMiniatures(initial);
    assert(initial.presentation.figures.every(f => Math.abs(f.pose.pitch) < 0.30));
    const blink = await play.waitFor(s => s.presentation.figures.some(f => f.pose.eye < 0.68),
      { read: READ, timeoutMs: 6500 });
    assert(blink.presentation.figures.some(f => f.pose.eye === 1), 'all three residents blinked in sync');
    await play.screenshot('r43-animal-blink');
    const awake = await play.waitFor(s => s.presentation.figures.every((f, i) =>
      f.pose.stretch !== blink.presentation.figures[i].pose.stretch && f.pose.eye === 1), { read: READ });
    assert.notEqual(awake.presentation.figures[0].pose.swish, blink.presentation.figures[0].pose.swish);
    assert.deepEqual(awake.residents, initial.residents);
    assert.equal(awake.writes, initial.writes);
    await play.screenshot('r43-breathing');
    await switchLevel('01');
    await settle();
  });

  // R44 — the OS preference is read on startup. Replay the same real inputs
  // after reload and check that even the commit goes straight to its end.
  await play.step('r44-reduced-motion', async () => {
    await play.page.emulateMedia({ reducedMotion: 'reduce' });
    await play.reload();
    await play.waitFor(s => s?.levelId === '01', { read: READ, timeoutMs: 30000 });
    if (!await play.page.locator('#menu').isHidden()) await click('#menu-continue');
    await settle();
    const stationary = await state();
    assert.equal(stationary.presentation.figures[0].pose.stretch, 1);
    assert(Math.abs(stationary.presentation.figures[0].pose.pitch) < 0.09);
    await toggle('F', 1, 0);
    const preview = await play.waitFor(s => s.hasDraftChanges, { read: READ });
    assert.equal(preview.presentation.routePads, 2);
    assert.deepEqual(preview.presentation.figures, stationary.presentation.figures);
    await play.screenshot('r44-quiet-preview');
    await play.page.emulateMedia({ reducedMotion: 'no-preference' });
    const resumed = await play.waitFor(s => s.presentation.figures[0].pose.look > 0.35, { read: READ });
    assert.equal(resumed.draftEditCount, 1);
    await play.page.emulateMedia({ reducedMotion: 'reduce' });
    const quiet = await play.waitFor(s => s.presentation.figures[0].pose.stretch === 1
      && s.presentation.figures[0].pose.look === 0, { read: READ });
    assert.deepEqual(quiet.camera, preview.camera);
    assert.deepEqual(quiet.presentation.figures, stationary.presentation.figures);
    await play.screenshot('r44-motion-changed');
    await click('#commit');
    const done = await play.waitFor(s => s.complete, { read: READ });
    assert.equal(done.animation, 'settled');
    assert.equal(done.presentation.arrivalLights, 0);
    assert.equal(done.presentation.arrivalZoom, 0);
    assert.equal(done.presentation.figures[0].pose.stride, 0);
    assert.deepEqual(done.presentation.figures[0].pose, stationary.presentation.figures[0].pose);
    checkMiniatures(done);
    await play.screenshot('r44-quiet-arrival');
  });

  // R45 — resume a real, incomplete game, including the deliberately
  // blocked last stroke. Both undo stacks must work after a cold reload.
  await play.step('r45-resume-attempt', async () => {
    await switchLevel('04');
    await settle();
    await toggle('F', 3, 2);
    await toggle('T', 3, 3);
    await commit();
    await click('#hint-btn');
    await waitForDom(() => document.querySelector('#hint-btn')?.textContent === '提示 1/3');
    await toggle('S', 3, 2);
    const before = await play.waitFor(s => s.writes === 1 && s.conflictReasons.length > 0, { read: READ });
    const stored = () => play.page.evaluate(() => JSON.parse(localStorage.getItem('undrawn.save.v1') ?? '{}').resume);
    await waitForDom(() => JSON.parse(localStorage.getItem('undrawn.save.v1') ?? '{}').resume?.drafts.length === 2);
    assert.equal((await stored()).hints, 1);
    await play.reload();
    await play.waitFor(s => s?.levelId === '01', { read: READ, timeoutMs: 30000 });
    await waitForDom(() => document.querySelector('#menu-continue-label')?.textContent.includes('已改写'));
    assert((await text('#menu-continue-label')).includes('已改写 1 次'));
    await play.screenshot('r45-continue');
    await click('#menu-continue');
    const live = await play.waitFor(s => s?.levelId === '04', { read: READ, timeoutMs: 15000 });
    await settle();
    assert.equal(live.writes, 1);
    assert.equal(live.draftEditCount, 1);
    assert.deepEqual(live.residents, before.residents);
    assert.deepEqual(live.conflictReasons, before.conflictReasons);
    assert(live.canUndo && live.canUndoDraft);
    assert.equal(await count('.pixel[data-conflict]'), 3);
    await play.screenshot('r45-restored-conflict');
    await click('#undo');
    await play.waitFor(s => s.writes === 1 && !s.hasDraftChanges, { read: READ });
    await waitForDom(() => !document.querySelector('.pixel[data-conflict]'));
    assert.equal(await count('.pixel[data-conflict]'), 0);
    await click('#undo');
    await play.waitFor(s => s.writes === 0 && !s.canUndo, { read: READ });
    assert.equal((await stored()).hints, 1);
    await play.screenshot('r45-restored-undo');
    await tool('#reset');
    await waitForDom(() => !JSON.parse(localStorage.getItem('undrawn.save.v1') ?? '{}').resume);
    assert.equal(await stored(), undefined);
    await switchLevel('01');
    await settle();
    await toggle('F', 1, 0);
    await play.waitFor(s => s.hasDraftChanges, { read: READ });
    await play.reload();
    await play.waitFor(s => s?.levelId === '01', { read: READ, timeoutMs: 30000 });
    await click('#menu-continue');
    await play.waitFor(s => s.hasDraftChanges && s.canUndoDraft, { read: READ });
    await settle();
    await play.screenshot('r45-first-page-draft');
    await commit();
    assert.equal((await state()).complete, true);
    assert.equal(await stored(), undefined);
    assert.equal(await count('.pixel.editable:enabled'), 0);
    await tryDisabled(pixel('F', 1, 0));
    await wait(180);
    assert.equal((await state()).hasDraftChanges, false);
    await play.screenshot('r45-resumed-clear');
  });

  // R46 — toggle twice to cancel a stroke, then undo across a reload.
  // Tab previews must track the drawing even when the net draft is empty.
  await play.step('r46-draft-order-and-previews', async () => {
    const { page } = play;
    await switchLevel('04');
    await settle();
    await toggle('F', 3, 2);
    await toggle('T', 3, 3);
    await commit();
    await page.setViewportSize({ width: 390, height: 844 });
    await settle();
    await click('#mobile-view-tabs [data-view="S"]');
    await settle();
    const preview = () => page.locator('#mobile-view-tabs [data-view="S"] svg').innerHTML();
    assert.equal(await count('#mobile-view-tabs svg'), 3);
    const initialPreview = await preview();
    const toolbar = () => page.locator('#commit').boundingBox();
    const before = await toolbar();
    await toggle('S', 3, 2);
    await play.waitFor(s => s.conflictReasons.length > 0, { read: READ });
    assert.notEqual(await preview(), initialPreview);
    assert.deepEqual(await toolbar(), before);
    assert(await page.locator('#action-note #feedback[data-conflict="true"]').isVisible());
    await play.screenshot('r46-live-preview');
    await toggle('S', 3, 2);
    await play.waitFor(s => s.canUndoDraft && !s.hasDraftChanges && s.writes === 1, { read: READ });
    assert.equal(await preview(), initialPreview);
    await click('#more');
    await play.screenshot('r46-tools');
    await page.keyboard.press('Escape');
    assert(!await page.locator('#board-tools').isVisible());
    await play.reload();
    await play.waitFor(s => s?.levelId === '01', { read: READ, timeoutMs: 30000 });
    await click('#menu-continue');
    await play.waitFor(s => s.levelId === '04' && s.canUndoDraft && !s.hasDraftChanges, { read: READ });
    await settle();
    await click('#undo');
    await play.waitFor(s => s.hasDraftChanges && s.writes === 1, { read: READ });
    await page.keyboard.press('Control+z');
    await play.waitFor(s => !s.hasDraftChanges && !s.canUndoDraft && s.writes === 1, { read: READ });
    await click('#undo');
    await play.waitFor(s => !s.canUndo && s.writes === 0, { read: READ });
    await page.setViewportSize({ width: 1280, height: 720 });
    await settle();
    await play.screenshot('r46-undo-order');
  });

  // R47 — use only the keyboard for tools, hints and mobile tabs. Holding
  // a key must not reveal a second hint or change the camera behind a tab.
  await play.step('r47-button-feedback-and-keys', async () => {
    const { page } = play;
    await switchLevel('03');
    await settle();
    const focus = () => page.evaluate(() => document.activeElement.id);
    const more = page.locator('#more');
    const write = page.locator('#commit');
    assert(await write.isDisabled());
    await more.focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await focus(), 'cam-reset');
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('End');
    assert.equal(await focus(), 'reset');
    await page.keyboard.press('Escape');
    assert.equal(await focus(), 'more');
    assert.equal(await more.getAttribute('aria-expanded'), 'false');

    // The capture can blur a focused control. Capture a separate opening
    // so the uninterrupted Escape sequence above checks real focus return.
    await page.keyboard.press('ArrowUp');
    assert.equal(await focus(), 'reset');
    await page.keyboard.press('Home');
    assert.equal(await focus(), 'cam-reset');
    await play.screenshot('r47-keyboard-tools');
    await page.keyboard.press('Escape');
    assert(!await page.locator('#board-tools').isVisible());
    const before = await write.boundingBox();
    await page.keyboard.down('h');
    await waitForDom(() => document.querySelector('#hint-btn')?.dataset.tier === '1');
    await page.keyboard.down('h');
    await page.keyboard.up('h');
    await settle();
    assert.equal(await text('#hint-btn'), '提示 1/3');
    assert.deepEqual(await write.boundingBox(), before);
    assert.equal((await state()).writes, 0);
    await play.screenshot('r47-held-hint');

    await page.setViewportSize({ width: 390, height: 844 });
    await settle();
    const yaw = (await state()).camera.yaw;
    await page.locator('#tab-F').focus();
    for (const [key, view] of [['ArrowRight', 'T'], ['End', 'S'], ['Home', 'F']]) {
      await page.keyboard.press(key);
      assert.equal(await focus(), 'tab-' + view);
      assert.equal(await count('#mobile-view-tabs [aria-selected="true"][tabindex="0"]:focus'), 1);
      assert(await page.locator('#sheet-' + view).isVisible());
    }
    await settle();
    assert.equal((await state()).camera.yaw, yaw);
    for (const id of ['commit', 'undo', 'hint-btn', 'more']) {
      const box = await page.locator('#' + id).boundingBox();
      assert(box.width >= 44 && box.height >= 44, id + ' target too small');
    }
    await play.screenshot('r47-keyboard-tabs');
    await toggle('F', 2, 0);
    await click('#tab-S');
    await toggle('S', 0, 0);
    await play.waitFor(s => s.hasDraftChanges && s.conflictReasons.length === 0, { read: READ });
    assert(await write.isEnabled());
    assert.equal(await write.getAttribute('aria-busy'), 'false');
    const box = await write.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      assert(await write.evaluate(el => el.matches(':active') && getComputedStyle(el).filter === 'brightness(0.91)'));
      assert.equal((await state()).writes, 0);
      await play.screenshot('r47-press-feedback');
    } finally {
      await page.mouse.up();
    }
    await play.waitFor(s => s.complete && s.writes === 1 && s.animation === 'settled', { read: READ });
    await settle();
    await play.screenshot('r47-action-result');
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await play.step('r48-return-to-unfinished-page', async () => {
    await switchLevel('04');
    await settle();
    await tool('#reset');
    await play.waitFor(s => !s.hasDraftChanges && s.writes === 0, { read: READ });
    await toggle('F', 3, 2);
    await toggle('T', 3, 3);
    await commit();
    await toggle('S', 3, 2);
    const before = await play.waitFor(s => s.writes === 1 && s.conflictReasons.length > 0, { read: READ });
    await waitForDom(() => JSON.parse(localStorage.getItem('undrawn.save.v1')).resume?.drafts.length === 2);
    const recorded = (await storedGame()).resume;
    await click('#daily-open');
    await play.waitFor(s => s.levelId.startsWith('d'), { read: READ });
    await settle();
    await click('#level-select');
    assert.equal(await count('.menu-level.unfinished[data-level="04"]'), 1);
    await play.screenshot('r48-unfinished-mark');
    await click('.menu-level[data-level="04"]');
    const restored = await play.waitFor(s => s.levelId === '04' && s.writes === 1, { read: READ });
    await settle();
    assert.deepEqual(restored.residents, before.residents);
    assert.deepEqual(restored.conflictReasons, before.conflictReasons);
    assert.deepEqual((await storedGame()).resume, recorded);
    assert(restored.canUndo && restored.canUndoDraft);
    await play.screenshot('r48-return-from-daily');
    await click('#undo');
    await play.waitFor(s => !s.hasDraftChanges && s.writes === 1, { read: READ });
    await click('#undo');
    await play.waitFor(s => s.writes === 0, { read: READ });
  });

  await play.step('r49-tablet-focus-and-compare', async () => {
    const page = play.page;
    await switchLevel('24');
    await settle();
    await tool('#reset');
    await settle();
    await page.setViewportSize({ width: 820, height: 660 });
    await settle();
    const cell = '#sheet-F .pixel.editable:not(.on)';
    const box = await page.locator(cell).first().boundingBox();
    assert(box && box.width >= 38 && box.height >= 38);
    await click(cell);
    const before = await play.waitFor(s => s.hasDraftChanges, { read: READ });
    await settle();
    await play.screenshot('r49-focus');
    await click('#sheet-mode');
    assert.equal(await count('.view-panel:not([hidden])'), 3);
    assert((await uiMetrics()).viewOverflowX <= 2);
    await play.screenshot('r49-three-views');
    await click('#sheet-mode');
    await click('#tab-S');
    assert.equal(await count('#sheet-S:not([hidden])'), 1);
    assert.equal((await state()).draftEditCount, before.draftEditCount);
    await click('#undo');
    await play.waitFor(s => !s.hasDraftChanges, { read: READ });
    await page.setViewportSize({ width: 1280, height: 720 });
    await settle();
  });

  await play.step('r50-portable-backup', async () => {
    const page = play.page;
    const before = await storedGame();
    const board = await state();
    await openMenuSection('settings');
    const backup = page.waitForEvent('download', { timeout: 10_000 });
    await click('#save-export');
    const download = await backup;
    const path = await download.path();
    assert(path && download.suggestedFilename().endsWith('.json'));
    await page.locator('#backup-file').setInputFiles({
      name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{"save":1}'),
    });
    await waitForDom(() => document.querySelector('#backup-notice')?.textContent.includes('无效'));
    assert((await text('#backup-notice')).includes('无效'));
    assert.deepEqual(await storedGame(), before);
    await play.screenshot('r50-reject-unrelated-file');
    await page.locator('#backup-file').setInputFiles(path);
    await page.locator('#progress-dialog[open]').waitFor({ timeout: 5_000 });
    assert.equal(await text('#backup-notice'), '', 'a stale failure remained under the confirmation dialog');
    await play.screenshot('r50-confirm');
    await click('#progress-cancel');
    assert.deepEqual(await storedGame(), before);
    await page.locator('#backup-file').setInputFiles([]);
    await page.locator('#backup-file').setInputFiles(path);
    await click('#progress-confirm');
    assert((await text('#backup-notice')).includes('已合并'));
    assert.deepEqual((await storedGame()).cleared, before.cleared);
    await play.screenshot('r50-merged');
    await click('#menu-levels');
    assert.equal((await state()).levelId, board.levelId);
    assert.equal((await state()).writes, board.writes);
    await download.delete();
    await settle();
  });

  // A shared link goes through the worker's normal 01 boot. Neither that
  // temporary board nor a second visit should drop either unfinished page.
  await play.step('r51-shared-link-keeps-drafts', async () => {
    await switchLevel('01');
    await settle();
    await tool('#reset');
    await play.waitFor(s => s.levelId === '01' && !s.hasDraftChanges && s.writes === 0, { read: READ });
    await click(pixel('F', 1, 0));
    await play.waitFor(s => s.hasDraftChanges, { read: READ });
    await waitForDom(() => !!JSON.parse(localStorage.getItem('undrawn.save.v1')).resume);
    const draft = (await storedGame()).resume;
    assert.equal(draft?.id, '01');
    const route = new URL(play.page.url());
    route.search = '?challenge=d20260104';
    await play.page.goto(route.toString(), { waitUntil: 'domcontentloaded' });
    await waitForDom(() => document.querySelector('#boot-loading')?.hidden === true, 30_000);
    await play.waitFor(s => s.levelId === 'd20260104', { read: READ, timeoutMs: 30_000 });
    await settle();
    assert.deepEqual((await storedGame()).shelved.find(item => item.id === '01'), draft);
    await click('.view-panel:not([hidden]) .pixel.editable');
    await play.waitFor(s => s.hasDraftChanges, { read: READ });
    const daily = (await storedGame()).resume;
    assert.equal(daily?.id, 'd20260104');
    await play.reload();
    await play.waitFor(s => s.levelId === daily.id && s.hasDraftChanges, { read: READ, timeoutMs: 30_000 });
    await settle();
    assert.deepEqual((await storedGame()).resume, daily);
    await play.screenshot('r51-share-reload');
    await switchLevel('01');
    await settle();
    assert((await state()).hasDraftChanges);
    assert.deepEqual((await storedGame()).resume, draft);
    await play.screenshot('r51-preserved-first-page');
    await openMenuSection('daily');
    await click('#menu-pending summary');
    await play.screenshot('r51-earlier-draft-list');
    await click('#pending-list [data-level="d20260104"]');
    await play.waitFor(s => s.levelId === daily.id && s.hasDraftChanges, { read: READ });
    await settle();
    assert.deepEqual((await storedGame()).resume, daily);
    await click('#undo');
    await play.waitFor(s => !s.hasDraftChanges, { read: READ });
    await play.screenshot('r51-undo-on-return');
  });

  await play.step('r52-same-page-backup', async () => {
    const page = play.page;
    await switchLevel('01');
    await settle();
    const original = (await storedGame()).resume;
    assert.equal(original?.id, '01');
    assert((await state()).hasDraftChanges);
    await openMenuSection('settings');
    const pending = page.waitForEvent('download', { timeout: 10_000 });
    await click('#save-export');
    const download = await pending;
    const path = await download.path();
    assert(path);
    const chooseBackup = async () => {
      // Activating the real button resets the native file input, so
      // selecting the same file twice fires a change on both occasions.
      const chooser = page.waitForEvent('filechooser', { timeout: 8_000 });
      await click('#save-import');
      await (await chooser).setFiles(path);
      await page.locator('#progress-dialog[open]').waitFor({ timeout: 5_000 });
    };
    await click('#menu-levels');
    await click('#undo');
    await play.waitFor(s => !s.hasDraftChanges && !s.canUndoDraft, { read: READ });
    await waitForDom(() => !JSON.parse(localStorage.getItem('undrawn.save.v1')).resume);

    // The player has opened the matching page but made no strokes on this device.
    await openMenuSection('settings');
    await chooseBackup();
    assert((await text('#progress-description')).includes('恢复备份'));
    await click('#progress-confirm');
    assert.deepEqual((await storedGame()).resume, original);
    await click('#menu-back');
    await click('#menu-continue');
    await play.waitFor(s => s.levelId === '01' && s.hasDraftChanges && s.canUndoDraft, { read: READ });
    await settle();
    assert.deepEqual((await storedGame()).resume, original);
    await play.screenshot('r52-adopted-backup-draft');

    // A second stroke returns the sheet to its original appearance but
    // creates a real local undo history. That history must win on import.
    await click(pixel('F', 1, 0));
    await play.waitFor(s => !s.hasDraftChanges && s.canUndoDraft, { read: READ });
    await waitForDom(() => JSON.parse(localStorage.getItem('undrawn.save.v1')).resume?.drafts.length === 3);
    const local = (await storedGame()).resume;
    assert.equal(local?.drafts.length, original.drafts.length + 1);
    await openMenuSection('settings');
    await chooseBackup();
    assert((await text('#progress-description')).includes('本机为准'));
    await click('#progress-confirm');
    await click('#menu-levels');
    assert.deepEqual((await storedGame()).resume, local);
    await click('#undo');
    await play.waitFor(s => s.hasDraftChanges && s.canUndoDraft, { read: READ });
    await waitForDom(() => JSON.parse(localStorage.getItem('undrawn.save.v1')).resume?.drafts.length === 2);
    assert.deepEqual((await storedGame()).resume, original);
    await play.screenshot('r52-local-undo-wins');
    await download.delete();
  });

  // Reading or experimenting in Rules must never edit the real board.
  await play.step('r53-interactive-rule-sheet', async () => {
    const page = play.page;
    const initial = await state();
    assert(initial.hasDraftChanges);
    const saved = await storedGame();
    await click('#rule-toggle');
    assert(await page.locator('.dock[inert]').count());
    assert(await page.locator('.sidebar-scroll[inert]').count());
    assert.equal(await text('#demo-result'), '有方块');
    await click('[data-demo="T"]');
    await click('[data-demo="F"]');
    await click('[data-demo="T"]');
    assert.equal(await text('#demo-result'), '无方块');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('r');
    assert(!(await page.locator('#progress-dialog').isVisible()));
    await play.screenshot('r53-rule-example-off');
    await click('[data-demo="F"]');
    assert.equal(await text('#demo-result'), '有方块');
    await play.screenshot('r53-rule-example-on');
    await page.keyboard.press('Escape');
    await waitForDom(() => document.activeElement?.id === 'rule-toggle');
    assert.equal(await count('.dock[inert],.sidebar-scroll[inert]'), 0);
    assert.equal((await state()).draftEditCount, initial.draftEditCount);
    assert.deepEqual(await storedGame(), saved);
  });

  // A blocked rewrite should lead to the relevant drawing, without toggling
  // a cell or silently revealing a paid hint. Enter cannot bypass the guard.
  await play.step('r54-follow-conflict', async () => {
    const page = play.page;
    await switchLevel('02');
    await settle();
    await tool('#reset');
    await play.waitFor(s => s.writes === 0 && !s.hasDraftChanges && !s.canUndoDraft, { read: READ });
    await page.setViewportSize({ width: 390, height: 844 });
    await settle();
    await click('#tab-F');
    await setCell('F', 1, 0, true);
    await play.waitFor(s => s.conflictReasons.length > 0, { read: READ });
    const draft = (await storedGame()).resume;
    assert.equal(draft.hints, 0);
    const front = pixel('F', 1, 0);
    const top = pixel('T', 1, 2);
    const follow = async (selector) => {
      await click('#locate-note');
      await page.locator(selector + '[data-located]').waitFor({ state: 'visible', timeout: 4_000 });
      assert(await page.locator(selector).evaluate(el => el === document.activeElement));
      assert.deepEqual((await storedGame()).resume, draft);
    };
    await follow(top);
    await page.keyboard.press('Enter');
    await wait(200);
    assert.equal((await state()).draftEditCount, 1);
    assert(await page.locator('#commit').isDisabled());
    await play.screenshot('r54-related-view');
    await follow(front);
    await follow(top);
    await setCell('T', 1, 2, false);
    await play.waitFor(s => s.conflictReasons.length === 0 && s.draftEditCount === 2, { read: READ });
    assert(await page.locator('#commit').isEnabled());
    assert.equal((await storedGame()).resume.hints, 0);
    await play.screenshot('r54-conflict-resolved');
  });

  // Clearing a multi-cell draft is one reversible action, even after reload.
  await play.step('r55-cancel-reset-and-undo-clear', async () => {
    const page = play.page;
    const draft = (await storedGame()).resume;
    await page.keyboard.press('r');
    await waitForDom(() => document.activeElement?.id === 'progress-cancel');
    await play.screenshot('r55-reset-reviewed');
    await page.keyboard.press('Escape');
    await waitForDom(() => !document.querySelector('#progress-dialog').open);
    assert.deepEqual((await storedGame()).resume, draft);
    await tool('#draft-clear');
    await play.waitFor(s => !s.hasDraftChanges && s.canUndoDraft, { read: READ });
    const cleared = (await storedGame()).resume;
    assert.equal(cleared.drafts.length, draft.drafts.length + 1);
    await play.reload();
    await play.waitFor(s => s?.levelId === '01', { read: READ, timeoutMs: 30_000 });
    await click('#menu-continue');
    await play.waitFor(s => s.levelId === '02' && !s.hasDraftChanges && s.canUndoDraft, { read: READ });
    await settle();
    await click('#undo');
    await play.waitFor(s => s.levelId === '02' && s.draftEditCount === 2, { read: READ });
    assert.deepEqual((await storedGame()).resume, draft);
    await play.screenshot('r55-recovered-strokes');
    await page.setViewportSize({ width: 1280, height: 720 });
    await settle();
  });

  await play.step('r56-compass-and-pointer', async () => {
    const page = play.page;
    const saved = await storedGame();
    const home = (await state()).camera;
    const area = await page.locator('#world-area').boundingBox();
    const x = Math.round(area.x + area.width / 2), y = Math.round(area.y + area.height / 2);
    const drag = async (dx, dy) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy);
      await page.mouse.up();
      await wait(200);
    };
    await drag(2, 2);
    assert.deepEqual((await state()).camera, home, 'a small tap moved the world');
    await page.keyboard.press('Escape');
    await drag(84, 12);
    assert(Math.abs((await state()).camera.yaw - home.yaw) > .3, 'drag did not orbit');
    assert(await page.locator('#compass .compass-reset').isVisible());
    await play.screenshot('r56-turned-board');
    await click('#compass');
    await play.waitFor(s => s.camera.yaw === home.yaw, { read: READ });
    assert.deepEqual((await state()).camera, home);
    assert.deepEqual((await storedGame()).resume, saved.resume);
    await play.screenshot('r56-compass-reset');
  });

  return { requirements: 56, levelsCleared: cleared.length, cleared, performance: performanceReport };
}
