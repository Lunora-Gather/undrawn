/** Browser-realm DOM controller for the three drawing editors and HUD. */
import type { GameHost } from '@forgeax/engine/app';
import type {
  UiMessage, EngineToUi, EngineMessage, AnimationPhase, HintCell, HintMessage, LevelStatic,
} from './protocol.ts';
import { sameCheckpoint } from '../core/checkpoint.ts';
import type { Mechanic, ViewKind } from '../core/types.ts';
import {
  dateKeyFromLevelId, isCampaignLevelId, isDailyLevelId, isPracticeLevelId, parseGeneratedLevelId,
} from '../core/level-id.ts';
import { dailyTier, practiceLevelId, TIERS, weeklyTheme, type Tier } from '../core/generator.ts';
import { practiceTrioIds, shiftDateKey } from '../core/level-id.ts';
import { UNDRAWN_CHANNEL, UNDRAWN_PROTOCOL_VERSION } from './protocol.ts';
import { controlStyles } from './controls.ts';
import { companionViews, conflictHeadline, conflictTargets, projections, routeTargets, type DrawingTarget } from './drawing-guide.ts';
import { projectCompass } from './compass.ts';
import { createAudio } from './audio.ts';
import {
  allCleared, attemptFor, browserStorage, changePage, continueLevel, dailyCleared, emptySave, mendAvailable,
  mendedToday, outsideCampaign, practiceTrio, observeSave, reconcileBoard, recordClearWithPar, saveLevelIsValid,
  SAVE_KEY, visibleStreak, weekProgress, type SaveData,
} from './save.ts';
import { TEMPLATE } from './ui-template.ts';
import { CSS } from './ui-styles.ts';
import { titleStyles } from './title-page.ts';
import { setupBackups } from './backup-ui.ts';

/** The player's local calendar day, which is what a "daily" puzzle is keyed on. */
function todayKey(): string {
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** A practice seed the player has not just been given. Time-based, so two
 *  presses a second apart still give two different pages. */
let practiceCounter = 0;
function nextPracticeSeed(): number {
  practiceCounter += 1;
  const raw = (Date.now() % 9000) + practiceCounter * 7;
  return 1 + (raw % 9999);
}

type ViewInfo = { cells: string[]; editable: string[]; locked: string[]; fixedOn: string[] };
/** One coherent render view: once-per-level static facts + the live snapshot. */
type Snapshot = Omit<EngineToUi, 'views'> & Omit<LevelStatic, 'viewShape'> & {
  views: Record<ViewKind, ViewInfo>;
};

/** `color` fills the pixels (pastel, so the sheet stays calm); `ink` is the
 *  same hue dark enough to READ as 12px type (3.8-4.3 against the paper). */
const VIEW_META: Record<ViewKind, { name: string; axis: string; tone: string; color: string; ink: string }> = {
  F: { name: '主视图', axis: 'F(x,y)', tone: '雾蓝', color: '#B9CBDC', ink: '#63809B' },
  T: { name: '俯视图', axis: 'T(x,z)', tone: '暖金', color: '#D8B17B', ink: '#9C6A26' },
  S: { name: '侧视图', axis: 'S(z,y)', tone: '浅紫', color: '#C4BDD8', ink: '#786E97' },
};
/**
 * Colour-vision assistance. The authored accents are three light pastels whose
 * hue carries the difference while their lightness barely does, which is the
 * one thing a red-green deficiency erases. These three separate in lightness as
 * well as hue (Okabe-Ito sky blue / orange / reddish purple), so the drawings
 * stay tellable apart; the panel titles and positions were never the problem.
 */
const CVD_VIEW_META: Record<ViewKind, { color: string; ink: string }> = {
  F: { color: '#8FC7E8', ink: '#0B5E8A' },
  T: { color: '#E69F00', ink: '#8A5A00' },
  S: { color: '#CC79A7', ink: '#8A3F6B' },
};
/** The accent a drawing uses right now: authored, or the colour-vision one. */
let cvdOn = false;
/**
 * Phone-only: the world takes the whole screen while the drawings step aside.
 * A view mode, not progress, so it is deliberately NOT persisted — the next
 * session starts on the split that keeps both halves usable.
 */
let worldExpanded = false;
const accentOf = (view: ViewKind): { color: string; ink: string } =>
  (cvdOn ? CVD_VIEW_META[view] : { color: VIEW_META[view].color, ink: VIEW_META[view].ink });

const READOUT_DEFAULT = '地面网格 = (x, z) 坐标，与图纸刻度一致';
const CAMPAIGN_CHAPTERS = [
  { first: '01', label: '启蒙' },
  { first: '04', label: '变化' },
  { first: '08', label: '进阶' },
  { first: '16', label: '高层' },
];
/** Upper bound for a drawing cell. Wide viewports could afford ~60px, but a
 *  sheet that large stops reading as a drawing and starts reading as a board;
 *  42px keeps the three sheets inside the rail with the rule plate intact. */
const CELL_MAX = 42;
/** Ceiling for a TINY page (no drawing dimension above 4). The 42px cap exists
 *  to keep three 7x7 sheets inside the rail; a 3x1 page has no such problem, so
 *  the cap would only make the one thing the player touches look small next to
 *  a rule card three times its size. The first two pages are also the pages a
 *  first-time player learns the intersection on, so their cells get the width. */
const CELL_MAX_SMALL = 52;
const CELL_MIN = 14;
/** Phone ceiling. A phone shows one sheet at a time, so the desktop cap (which
 *  has to keep three sheets in the rail) is too tight here: the short F and S
 *  sheets can afford a full 44px touch target. */
const MOBILE_CELL_MAX = 44;
/** Phone floor. A 7x7 sheet at 44px needs 375px, which an 844px phone cannot
 *  spare next to the prelude, the view tabs and the dock; the sheet is the
 *  primary control there, so its cells shrink to 32px before the editor is
 *  allowed to push rows below the fold. */
const MOBILE_CELL_MIN = 32;
// A seven-row sheet needs extra room on short phones. Its 3D preview
// can still expand to full height with the persistent expand button.
function worldMin(rows: number): number {
  if (innerHeight < 610) return 116;
  return rows >= 7 && innerHeight < 700 ? 134 : 180;
}
function phoneCellMin(): number { return innerHeight < 610 ? 26 : MOBILE_CELL_MIN; }
// Prefer a readable world preview until the sheet hits the tap target floor.
function worldShare(rows: number): number {
  return Math.max(worldMin(rows), Math.round(window.innerHeight * 0.38));
}
/** One labelled fact: the number in ink, its unit in the margin colour. Shared
 *  by the menu's record and the ending card, so both read the same way. The
 *  label keeps a trailing space, because `textContent` is what a screen reader
 *  (and the acceptance script) reads — "无提示最优 25 关", not "无提示最优25 关". */
function statCell(label: string, value: string, tail = ''): HTMLElement {
  const node = document.createElement('div');
  node.className = 'stat-cell';
  if (label) node.append(label);
  if (value) {
    const strong = document.createElement('strong');
    strong.textContent = value;
    node.append(strong);
  }
  if (tail) node.append(tail);
  return node;
}

/** Which world coordinate a drawing pixel fixes, and which axis it spans. */
function hoverText(view: ViewKind, a: number, b: number): string {
  const fixed = view === 'F'
    ? `x=${a} y=${b}，穿过所有 z`
    : view === 'T'
      ? `x=${a} z=${b}，穿过所有 y`
      : `z=${a} y=${b}，穿过所有 x`;
  return `${view}(${a},${b}) · 固定 ${fixed}`;
}

/**
 * One rule-plate line per EXPLICIT mechanic tag from LevelData. A harder level
 * ADDS tags, so its plate grows; a new level with two protected cells but no
 * phase puzzle can no longer inherit a wrong "two phases" rule from a guessed
 * threshold. The first tag is the invariant, the last is the compact headline.
 */
const MECHANIC_RULES: Record<Mechanic, string> = {
  intersection: '关闭一格，会移除它控制的整列可改写方块。',
  ghost: '保护区必须留空。出现红框时，点「定位」查看相关格子。',
  'multi-resident': '所有居民一起出发，可以分几次送达。',
  checkpoint: '按顺序经过同色菱形检查点，再去星标终点。',
  'time-rewrite': '一段路用完后，可以收起它，再把桥搭到别处。',
  phase: '一组路只用一对主视格和侧视格。混开可能会在保护区生成方块。',
  return: '去程走过的桥，返程可能还要再搭一次。',
  height: '主视图和侧视图的行号表示高度。桥面要齐平，头顶要留一格。',
};

function ruleFacts(s: Snapshot): { facts: string; points: string[] } {
  const views = ['F', 'T', 'S'] as const;
  const editable = views.reduce((n, v) => n + s.views[v].editable.length, 0);
  const parts = [`${editable} 格可改写`];
  if (s.mechanics.includes('ghost')) parts.push(`${s.protectedVoxels.length} 处保护空间`);
  if (s.mechanics.includes('checkpoint')) parts.push(`${s.checkpointCount} 个检查点`);
  parts.push(`最少 ${s.minWrites} 次改写`);
  const points = s.mechanics.map((m) => MECHANIC_RULES[m] ?? '本关新增机制');
  return { facts: parts.join(' · '), points };
}

export interface UiController {
  dispose(): void;
}

export function createUndrawnUi(host: Pick<GameHost, 'uiRoot' | 'port'>): UiController {
  const root = host.uiRoot;
  const port = host.port;
  if (!root || !port) throw new Error('UNDRAWN UI requires uiRoot and gameHost.port');

  // Safe-area insets are only exposed when the viewport opts into edge-to-edge
  // layout. Keep the host's original content so hot reload can restore it.
  const viewportMeta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const viewportContent = viewportMeta?.getAttribute('content') ?? null;
  if (viewportMeta && viewportContent && !/(?:^|,)\s*viewport-fit=cover(?:\s*,|\s*$)/.test(viewportContent)) {
    viewportMeta.setAttribute('content', `${viewportContent}, viewport-fit=cover`);
  }

  /** Debug telemetry is opt-in (?telemetry=1); production frames stay clean. */
  const params = new URLSearchParams(window.location.search);
  const telemetry = params.get('telemetry') === '1';
  const challengeParam = params.get('challenge');
  const challengeId = challengeParam && isDailyLevelId(challengeParam)
    && dateKeyFromLevelId(challengeParam) <= todayKey() ? challengeParam : undefined;
  /** `?play=1` and a shared daily challenge both skip the opening menu. */
  const quickPlay = params.get('play') === '1';
  let directEntry = challengeId ?? (quickPlay ? '01' : undefined);
  const skipIntro = directEntry !== undefined;
  /** `?turn=0` silences the page-turn veil for screenshot harnesses, which
   *  capture frames right after a level switch. Players never need it. */
  const turnOff = params.get('turn') === '0';
  /** OS preference: skip the 3D rebuild / walking interpolation entirely. */
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const syncMotion = (): void => send({ kind: 'motion', reduced: motionQuery.matches });
  const storage = browserStorage();
  const saveFile = observeSave(storage);
  let save: SaveData = saveFile.initial;
  const audio = createAudio();
  audio.setMuted(save.muted);
  // The saved colour-vision switch is applied before the first panel is built,
  // so the very first frame already uses the right accents.
  cvdOn = save.cvd;
  let menuOpen = !skipIntro;
  let openingMenu = !skipIntro;
  let endingOpen = false;
  let transitionTimer = 0;
  /** One page turn: sheet fade-in, light climbing out of the top, fade-out.
   *  Kept in sync with the undrawn-page-* keyframes in the stylesheet. */
  const PAGE_TURN_MS = 560;
  /** The page the current turn is heading to; see playTransition(). */
  let turnToken = '';
  let prevComplete = false;
  let prevConflict = 0;
  let prevArrived = 0;
  let prevLevel = '';
  let endingPending = false;
  /** After "clear save", no snapshot may silently recreate the save file. */
  let persistencePaused = false;
  let paused = false;
  let localSaved = !!storage;
  let disposed = false;
  const send = (msg: UiMessage) => {
    // A paused game takes no input. The pause message itself must still pass,
    // and so must a viewport resize: it only keeps the projection honest.
    if (paused && msg.kind !== 'pause' && !(msg.kind === 'camera' && msg.action === 'aspect')) return;
    if (msg.kind === 'camera' && msg.action !== 'aspect') {
      compassNode.toggleAttribute('data-adjusted', msg.action !== 'reset');
    } else if (msg.kind === 'level' || msg.kind === 'next' || msg.kind === 'reset') {
      compassNode.removeAttribute('data-adjusted');
    }
    port.postMessage({
      channel: UNDRAWN_CHANNEL, version: UNDRAWN_PROTOCOL_VERSION, ...msg,
    });
  };

  const style = document.createElement('style');
  style.textContent = CSS + controlStyles + titleStyles;
  root.appendChild(style);

  const shell = document.createElement('div');
  shell.className = 'undrawn-ui';
  shell.dataset.largeText = save.largeText === true ? 'true' : 'false';
  // The template only contains static markup and the built-in icons.
  // Every dynamic string below is built with textContent / replaceChildren, so
  // no level- or player-derived value can ever become markup.
  shell.innerHTML = TEMPLATE;
  root.appendChild(shell);

  const el = <T extends Element>(sel: string): T => {
    const node = shell.querySelector<T>(sel);
    if (!node) throw new Error(`UNDRAWN UI missing ${sel}`);
    return node;
  };
  const viewsHost = el<HTMLDivElement>('#views');
  const sheetMode = el<HTMLButtonElement>('#sheet-mode');
  const mobileViewsNode = el<HTMLDivElement>('#mobile-view-tabs');
  const levelSelectNode = el<HTMLButtonElement>('#level-select');
  const levelPrevNode = el<HTMLButtonElement>('#level-prev');
  const levelNextNode = el<HTMLButtonElement>('#level-next');
  const levelPagerNode = el<HTMLElement>('.level-prev-next');
  const titleNode = el<HTMLElement>('#level-title');
  const themeNode = el<HTMLElement>('#level-theme');
  const msgNode = el<HTMLElement>('#message');
  const writesNode = el<HTMLElement>('#writes');
  const bestNode = el<HTMLElement>('#best');
  const stuckNode = el<HTMLElement>('#stuck');
  const stuckCardNode = el<HTMLElement>('#stuck-card');
  const progressNode = el<HTMLElement>('#progress');
  const conflictNode = el<HTMLElement>('#conflict');
  // The hint SENTENCE lives in #hint (a line under the drawings); the dock
  // button that asks for it is #hint-btn. They must never share an id: with a
  // duplicate, querySelector returned the line for both, so the click listener
  // and the disabled state landed on the wrong element.
  const hintNode = el<HTMLElement>('#hint');
  const endingNode = el<HTMLElement>('#ending');
  const commitNode = el<HTMLButtonElement>('#commit');
  const nextNode = el<HTMLButtonElement>('#next');
  const practiceNextNode = el<HTMLButtonElement>('#practice-next');
  const hintBtn = el<HTMLButtonElement>('#hint-btn');
  const hintLabel = el<HTMLElement>('#hint-btn span');
  const nextLabel = el<HTMLElement>('#next span');
  const commitLabel = el<HTMLElement>('#commit span');
  const noteNode = el<HTMLElement>('#rail-note');
  const goalNode = el<HTMLElement>('#rule-goal');
  const toggleNode = el<HTMLButtonElement>('#rule-toggle');
  const detailNode = el<HTMLElement>('#rule-detail');
  const demoSwitches = [...detailNode.querySelectorAll<HTMLButtonElement>('button[data-demo]')];
  const demoResult = el<HTMLOutputElement>('#demo-result');
  const detailBadgeNode = el<HTMLElement>('#detail-badge');
  const detailGoalNode = el<HTMLElement>('#detail-goal');
  const detailFactsNode = el<HTMLElement>('#detail-facts');
  const detailPointsNode = el<HTMLElement>('#detail-points');
  const phaseDetailNode = el<HTMLDetailsElement>('#phase-detail');
  const phaseDetailRowsNode = el<HTMLElement>('#phase-detail-rows');
  const clearNextNode = el<HTMLElement>('#clear-next');
  const clearHookNode = el<HTMLButtonElement>('#clear-hook');
  const clearShareNode = el<HTMLButtonElement>('#clear-share');
  const clearMiniNode = el<HTMLElement>('#clear-mini');
  const clearParNode = el<HTMLElement>('#clear-par');
  const guideNode = el<HTMLElement>('#guide');
  const coachNode = el<HTMLElement>('#coach');
  const worldExpandNode = el<HTMLButtonElement>('#world-expand');
  const coachRingNode = el<HTMLElement>('#coach-ring');
  const coachTipNode = el<HTMLElement>('#coach-tip');
  const coachStepNode = el<HTMLElement>('#coach-step');
  const coachTextNode = el<HTMLElement>('#coach-text');
  const feedbackNode = el<HTMLElement>('#feedback');
  const readNoteNode = el<HTMLButtonElement>('#read-note');
  const locateNode = el<HTMLButtonElement>('#locate-note');
  const fullNoteNode = el<HTMLElement>('#full-note');
  const a11yDiagnosisNode = el<HTMLElement>('#a11y-diagnosis');
  const animNode = el<HTMLElement>('#anim-status');
  const animTextNode = el<HTMLElement>('#anim-text');
  const compassNode = el<HTMLButtonElement>('#compass');
  const compassAxes = {
    x: el<SVGLineElement>('#compass-axis-x'),
    y: el<SVGLineElement>('#compass-axis-y'),
    z: el<SVGLineElement>('#compass-axis-z'),
  };
  const compassLabels = {
    x: el<SVGTextElement>('#compass-label-x'),
    y: el<SVGTextElement>('#compass-label-y'),
    z: el<SVGTextElement>('#compass-label-z'),
  };
  const compassViewNode = el<HTMLElement>('#compass-view');
  const readoutNode = el<HTMLElement>('#world-readout');
  const scrollNode = el<HTMLDivElement>('.sidebar-scroll');
  const preludeNode = el<HTMLDivElement>('.prelude');
  const dockNode = el<HTMLElement>('.dock');
  const draftToolsNode = el<HTMLElement>('#draft-tools');
  const draftCountNode = el<HTMLElement>('#draft-count');
  const undoNode = el<HTMLButtonElement>('#undo');
  const moreNode = el<HTMLButtonElement>('#more');
  const toolsNode = el<HTMLDivElement>('#board-tools');
  const draftClearNode = el<HTMLButtonElement>('#draft-clear');
  const worldArea = el<HTMLDivElement>('#world-area');
  const transitionNode = el<HTMLDivElement>('#transition');
  const bootLoadingNode = el<HTMLDivElement>('#boot-loading');
  const menuNode = el<HTMLDivElement>('#menu');
  const menuCard = el<HTMLElement>('#menu .menu-card');
  const menuHomeNode = el<HTMLElement>('#menu-home');
  const menuBackNode = el<HTMLButtonElement>('#menu-back');
  const menuIntroNode = el<HTMLElement>('#menu-intro');
  const menuIntroText = menuIntroNode.textContent;
  const menuCampaignSummaryNode = el<HTMLElement>('#menu-campaign-summary');
  const menuDailySummaryNode = el<HTMLElement>('#menu-daily-summary');
  const menuPages = {
    campaign: {
      entry: el<HTMLButtonElement>('#menu-show-campaign'),
      panel: el<HTMLElement>('#menu-campaign'),
      heading: el<HTMLElement>('#menu-campaign-heading'),
    },
    daily: {
      entry: el<HTMLButtonElement>('#menu-show-daily'),
      panel: el<HTMLElement>('#menu-daily-panel'),
      heading: el<HTMLElement>('#menu-daily-heading'),
    },
    settings: {
      entry: el<HTMLButtonElement>('#menu-show-settings'),
      panel: el<HTMLElement>('#menu-settings-panel'),
      heading: el<HTMLElement>('#menu-settings-heading'),
    },
  };
  type MenuPage = 'home' | keyof typeof menuPages;
  let menuPage: MenuPage = 'home';
  const menuStartNode = el<HTMLButtonElement>('#menu-start');
  const menuStartLabel = el<HTMLElement>('#menu-start span');
  const menuRestartNode = el<HTMLButtonElement>('#menu-restart');
  const menuContinueNode = el<HTMLButtonElement>('#menu-continue');
  const menuContinueVerb = el<HTMLElement>('#menu-continue-verb');
  const menuContinueLabel = el<HTMLElement>('#menu-continue-label');
  const menuLevelsNode = el<HTMLButtonElement>('#menu-levels');
  const menuMasteryNode = el<HTMLButtonElement>('#menu-mastery');
  const menuRandomNode = el<HTMLButtonElement>('#menu-random');
  const menuLevelListNode = el<HTMLDivElement>('#menu-level-list');
  const menuSoundNode = el<HTMLInputElement>('#menu-sound');
  const menuCvdNode = el<HTMLInputElement>('#menu-cvd');
  const menuTextSizeNode = el<HTMLInputElement>('#menu-text-size');
  const menuResetNode = el<HTMLButtonElement>('#menu-reset');
  const progressDialog = el<HTMLDialogElement>('#progress-dialog');
  const progressTitle = el<HTMLElement>('#progress-title');
  const progressDescription = el<HTMLElement>('#progress-description');
  const progressCancel = el<HTMLButtonElement>('#progress-cancel');
  const progressConfirm = el<HTMLButtonElement>('#progress-confirm');
  let progressInvoker: HTMLButtonElement | undefined;
  let confirmedProgressAction: (() => void) | undefined;
  const menuEndingNode = el<HTMLButtonElement>('#menu-ending');
  const menuStatsNode = el<HTMLElement>('#menu-stats');
  const menuOpenNode = el<HTMLButtonElement>('#menu-open');
  const dailyOpenNode = el<HTMLButtonElement>('#daily-open');
  const dailyOpenLabelNode = el<HTMLElement>('#daily-open-label');
  const menuDailyNode = el<HTMLButtonElement>('#menu-daily');
  const menuDailyLabelNode = el<HTMLElement>('#menu-daily-label');
  const menuDailyStatusNode = el<HTMLElement>('#menu-daily-status');
  const menuWeekNode = el<HTMLElement>('#menu-week');
  const menuWeekSummaryNode = el<HTMLElement>('#menu-week-summary');
  const menuArchiveListNode = el<HTMLDivElement>('#menu-archive-list');
  const menuArchiveNode = el<HTMLDetailsElement>('#menu-archive');
  const pendingNode = el<HTMLDetailsElement>('#menu-pending');
  const pendingCount = el<HTMLElement>('#pending-count');
  const pendingList = el<HTMLElement>('#pending-list');
  const menuPracticeLabelNode = el<HTMLElement>('#menu-practice-label');
  const menuPracticeNodes = {
    easy: el<HTMLButtonElement>('#menu-practice-easy'),
    medium: el<HTMLButtonElement>('#menu-practice-medium'),
    hard: el<HTMLButtonElement>('#menu-practice-hard'),
  };
  const endingScreenNode = el<HTMLDivElement>('#ending-screen');
  const endingStatsNode = el<HTMLElement>('#ending-stats');
  const endingPagesNode = el<HTMLElement>('#ending-pages');
  const pauseNode = el<HTMLDivElement>('#pause-veil');
  const saveStatus = el<HTMLElement>('#save-status');
  const saveWarning = el<HTMLElement>('#save-warning');
  const endingCloseNode = el<HTMLButtonElement>('#ending-close');
  const endingReplayNode = el<HTMLButtonElement>('#ending-replay');
  let state: Snapshot | undefined;
  /** Level-authored facts arrive once per level; snapshots carry only change. */
  let staticCache: LevelStatic | undefined;
  let pendingSnapshot: EngineToUi | undefined;
  let toastTimer = 0;
  let lastToastSeq = -1;
  let animating = false;
  let dragging = false;
  let detailOpen = false;
  let shownLevel = '';
  let levelIndexSignature = '';
  let mobileView: ViewKind = 'F';
  let paintValue: boolean | undefined;
  let lastPaintKey = '';
  let tap: { id: number; x: number; y: number; pixel: HTMLButtonElement } | undefined;
  const mobileFocus = (): boolean => window.innerWidth <= 560;
  // Wide boards need space for seven coordinates per axis. At tablet
  // widths offer a readable sheet by default without losing the overview.
  let focusOverride: boolean | undefined;
  const verticalTabs = (): boolean => innerWidth > 560 && innerWidth <= 1100 && innerHeight <= 380;
  const compactEditor = (): boolean => mobileFocus() || (innerWidth <= 1100 && innerHeight <= 560);
  const boardWidth = (): number => state ? Math.max(state.size[0], state.size[2]) : 0;
  const canZoomSheets = (): boolean => !compactEditor() && boardWidth() >= 5;
  const singleSheet = (): boolean => compactEditor() || (canZoomSheets()
    && (focusOverride ?? (innerWidth < 1100 && boardWidth() > 5)));

  // The example is intentionally local to the rules. It cannot issue an
  // engine action, consume a hint or modify a saved drawing.
  function showIntersection(): void {
    const solid = demoSwitches.every(button => button.getAttribute('aria-pressed') === 'true');
    demoResult.toggleAttribute('data-off', !solid);
    demoResult.querySelector('span')!.textContent = solid ? '有方块' : '无方块';
  }
  for (const button of demoSwitches) {
    button.addEventListener('click', () => {
      button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
      showIntersection();
      audio.cue('toggle');
    });
  }

  const setDetail = (open: boolean): void => {
    const restore = detailOpen && !open;
    detailOpen = open;
    detailNode.hidden = !open;
    scrollNode.inert = dockNode.inert = compassNode.inert = open;
    shell.dataset.detail = open ? 'open' : '';
    toggleNode.setAttribute('aria-expanded', String(open));
    toggleNode.classList.toggle('active', open);
    if (open) {
      endPaint();
      toolsNode.hidePopover();
      fullNoteNode.hidePopover();
      for (const button of demoSwitches) button.setAttribute('aria-pressed', 'true');
      showIntersection();
      detailNode.scrollTop = 0;
      detailNode.querySelector('button')?.focus({ preventScroll: true });
    } else if (restore) {
      toggleNode.focus({ preventScroll: true });
    }
    renderCoach();
  };

  /** Rebuild the menu index only when the engine's level list changes. */
  function syncLevelIndex(s: Snapshot): void {
    const sig = s.levelTabs.map((t) => t.id).join('|');
    if (sig === levelIndexSignature) return;
    levelIndexSignature = sig;
    buildMenuLevels(s.levelTabs);
  }

  /** The daily page is the reason to come back tomorrow, so it does not live
   *  one menu deep: the chip says whether today's page is still waiting and
   *  takes the player straight to it. */
  function syncDailyChip(): void {
    const today = todayKey();
    dailyOpenNode.hidden = state?.levelId === `d${today.replace(/-/g, '')}`;
    const done = dailyCleared(save, today);
    const streak = visibleStreak(save, today);
    dailyOpenNode.dataset.done = done ? 'true' : 'false';
    dailyOpenLabelNode.textContent = done
      ? (streak > 0 ? `今日 ✓ ${streak} 天` : '今日 ✓')
      : '今日一题';
    dailyOpenNode.title = done
      ? `今日一题已完成 · 连续 ${streak} 天 · 点击重做`
      : streak > 0
        ? `今日一题还没做 · 连续 ${streak} 天仍在延续`
        : '每日一题：每天一张图纸，全部人同一张';
  }

  /** A stale cached UI bundle must fail loudly, not render a half snapshot. */
  let versionErrorShown = false;
  const rejectVersion = (): void => {
    if (versionErrorShown) return;
    versionErrorShown = true;
    conflictNode.textContent = '⚠ 界面与引擎协议版本不一致，请刷新页面重新载入';
    conflictNode.classList.add('active');
    guideNode.hidden = false;
    guideNode.textContent = '协议版本不匹配：请刷新页面。';
    console.error('[UNDRAWN] protocol version mismatch');
  };

  let lastYaw = NaN, lastPitch = NaN;
  function renderHeading(yaw: number, pitch: number, distance: number, aspect: number): void {
    worldArea.dataset.cameraDistance = String(distance);
    worldArea.dataset.cameraAspect = String(aspect);
    if (yaw === lastYaw && pitch === lastPitch) return;
    lastYaw = yaw;
    lastPitch = pitch;
    const { labels, view, alignment } = projectCompass(yaw, pitch);
    for (const { key, x, y, lx, ly } of labels) {
      compassAxes[key].setAttribute('x2', x.toFixed(2));
      compassAxes[key].setAttribute('y2', y.toFixed(2));
      compassLabels[key].setAttribute('x', lx.toFixed(2));
      compassLabels[key].setAttribute('y', ly.toFixed(2));
    }
    if (view !== compassNode.dataset.view) {
      const name = VIEW_META[view].name;
      compassViewNode.textContent = name.slice(0, 2) + ' ' + view;
      compassNode.dataset.view = view;
      compassNode.title = '接近' + name + ' · 点击复位视角';
      compassNode.setAttribute('aria-label', '复位视角，当前接近' + name);
    }
    compassNode.dataset.aligned = alignment.toFixed(2);
  }

  const onMessage = (event: MessageEvent) => {
    const data = event.data as EngineMessage | undefined;
    if (!data) return;
    if (data.version !== UNDRAWN_PROTOCOL_VERSION) { rejectVersion(); return; }
    if (data.kind === 'anim') { renderAnimation(data); return; }
    if (data.kind === 'hint') { applyHint(data); return; }
    if (data.kind === 'pick') { applyPick(data.voxel, data.pinned); return; }
    if (data.kind === 'heading') {
      renderHeading(data.yaw, data.pitch, data.distance, data.aspect);
      return;
    }
    if (data.kind === 'static') {
      staticCache = data.static;
      // Observable proof that immutable level data is sent ONCE per level:
      // clicks, hovers and camera echoes must never bump this counter.
      worldArea.dataset.staticFrames = String(Number(worldArea.dataset.staticFrames ?? '0') + 1);
      // A level switch sends the static block immediately BEFORE its first
      // snapshot. Buffer any snapshot that raced ahead of the cache.
      const waiting = pendingSnapshot;
      pendingSnapshot = undefined;
      if (waiting) applySnapshot(waiting);
      return;
    }
    if (data.kind !== 'state') return;
    if (!staticCache || staticCache.levelId !== data.levelId) {
      pendingSnapshot = data;
      return;
    }
    applySnapshot(data);
  };
  port.addEventListener('message', onMessage);
  port.start();

  /** Merge the immutable level facts with a live snapshot. The rest of the UI
   *  keeps reading one `state` object, so no render path needs to know that
   *  the wire format is incremental. */
  function applySnapshot(data: EngineToUi): void {
    // The worker boots on 01, then handles the requested page. Its empty
    // startup snapshots must never replace a draft when following a link.
    if (directEntry) {
      if (data.levelId !== directEntry || (attemptFor(save, directEntry) && data.resumedHints === undefined)) return;
      directEntry = undefined;
    }
    bootLoadingNode.hidden = true;
    const info = staticCache!;
    const { viewShape, ...facts } = info;
    const views = {} as Record<ViewKind, ViewInfo>;
    for (const view of ['F', 'T', 'S'] as const) {
      views[view] = { ...viewShape[view], cells: data.views[view].cells };
    }
    state = { ...facts, ...data, views } as Snapshot;
    // A hint describes the next rewrite from ONE committed world. Once the
    // player has rewritten (or undone, reset, switched level), that world is
    // gone, so the advice must not linger on the drawings.
    if (hint && (hint.writes !== data.writes || hint.levelId !== data.levelId)) clearHint();
    // A pick names a voxel of the world the pointer was over. Once a rewrite
    // removes it, the three cells must stop claiming it — and the engine has to
    // hear about it, or its own state would still hold a pin on a gone block.
    if (pickedVoxel && !voxelStillDrawn(pickedVoxel)) {
      applyPick(null);
      send({ kind: 'pickClear' });
    }
    worldArea.dataset.stateFrames = String(Number(worldArea.dataset.stateFrames ?? '0') + 1);
    onStateChanged();
    render();
  }

  /** The status line is a ONE-SHOT toast, not a permanent HUD row. Its text
   *  stays in the DOM (acceptance scripts and screen readers still read it),
   *  while visibility is keyed to `messageSeq`: the many snapshots that echo
   *  the same sentence never re-trigger the fade-in. */
  function showToast(text: string, seq: number, levelAnnouncement = false): void {
    msgNode.textContent = text;
    msgNode.dataset.levelAnnouncement = String(levelAnnouncement);
    if (!text) {
      msgNode.classList.remove('show');
      if (toastTimer) { window.clearTimeout(toastTimer); toastTimer = 0; }
      return;
    }
    if (seq === lastToastSeq) return;
    lastToastSeq = seq;
    if (toastTimer) window.clearTimeout(toastTimer);
    requestAnimationFrame(() => msgNode.classList.add('show'));
    toastTimer = window.setTimeout(() => {
      toastTimer = 0;
      msgNode.classList.remove('show');
    }, 2400);
  }

  /** Render the post-rewrite "who is stuck and why" card. Input lines have the
   *  shape `居民 A 去检查点 2 (x,y,z)：(x,y,z) 缺少支撑方块 · 可尝试让该处亮起`.
   *  Split at the full-width colon into a bold headline and a calm detail line;
   *  the raw sentence stays in #stuck for the playthrough assertion. */
  function renderStuckCard(lines: string[]): void {
    if (lines.length === 0) {
      stuckCardNode.replaceChildren();
      stuckCardNode.hidden = true;
      return;
    }
    stuckCardNode.hidden = false;
    const rows = lines.map((line) => {
      const row = document.createElement('div');
      row.className = 'stuck-row';
      const split = line.indexOf('：');
      if (split < 0) {
        row.textContent = line;
        return row;
      }
      const head = document.createElement('div');
      head.className = 'stuck-head';
      head.textContent = line.slice(0, split);
      const detail = document.createElement('div');
      detail.className = 'stuck-detail';
      detail.textContent = line.slice(split + 1);
      row.append(head, detail);
      return row;
    });
    stuckCardNode.replaceChildren(...rows);
  }

  /** Settings and progress use the same storage key as previous releases. */
  function saveLocally(): void {
    const ok = saveFile.write(save);
    if (ok === localSaved) return;
    localSaved = ok;
    renderSaveStatus();
  }

  function persist(): void {
    save = { ...save, at: Date.now() };
    saveLocally();
  }

  function renderSaveStatus(): void {
    saveStatus.textContent = localSaved ? '自动保存在此浏览器，换设备前请导出备份。'
      : '浏览器无法保存，请在离开前导出备份。';
    saveStatus.dataset.state = localSaved ? 'local' : 'failed';
    saveWarning.hidden = localSaved;
  }

  // Pause both the engine and audio while the document is in the background.
  function setPaused(value: boolean): void {
    if (value === paused) return;
    paused = value;
    if (paused) { toolsNode.hidePopover(); fullNoteNode.hidePopover(); }
    shell.dataset.paused = value ? '1' : '0';
    pauseNode.hidden = !value;
    if (value) {
      resetInteractionState();
      if (progressDialog.open) progressDialog.close();
      if (toastTimer) { window.clearTimeout(toastTimer); toastTimer = 0; }
      msgNode.classList.remove('show');
      audio.suspend();
    } else {
      audio.resume();
    }
    send({ kind: 'pause', paused: value });
    if (!value) {
      syncMotion();
      send({ kind: 'palette', cvd: save.cvd });
    }
  }

  function levelIds(): string[] { return state ? state.levelTabs.map((t) => t.id) : []; }

  /** Human label for any level id, including the generated pages the tab row
   *  knows nothing about. Never shows a raw `d20261207` to a player. */
  function levelLabel(id: string, short = false): string {
    if (isCampaignLevelId(id)) return state?.levelTabs.find((t) => t.id === id)?.label ?? id;
    const spec = parseGeneratedLevelId(id);
    if (spec?.kind === 'daily') {
      const [, month, day] = spec.dateKey.split('-');
      return short ? `每日 · ${Number(month)}/${Number(day)}` : `每日一题 · ${Number(month)}月${Number(day)}日`;
    }
    if (spec?.kind === 'practice') {
      const label = practiceTrioIds(todayKey()).some((page) => page === id) ? '今日练习' : '随机练习';
      return `${short ? '练习' : label} · ${TIERS[spec.tier].label}`;
    }
    return id;
  }

  function buildMenuLevels(tabs: { id: string; label: string }[]): void {
    menuLevelListNode.replaceChildren();
    let buttons = menuLevelListNode;
    for (const tab of tabs) {
      const chapter = CAMPAIGN_CHAPTERS.find(({ first }) => first === tab.id);
      if (chapter) {
        const group = document.createElement('div');
        group.className = 'chapter-group';
        group.setAttribute('role', 'group');
        const label = document.createElement('span');
        label.className = 'chapter-label';
        label.id = `chapter-${chapter.first}`;
        label.textContent = chapter.label;
        group.setAttribute('aria-labelledby', label.id);
        buttons = document.createElement('div');
        buttons.className = 'chapter-tabs';
        group.append(label, buttons);
        menuLevelListNode.append(group);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-level';
      btn.dataset.level = tab.id;
      btn.title = `${tab.id} · ${tab.label}`;
      const number = document.createElement('b');
      number.textContent = tab.id;
      const name = document.createElement('span');
      name.textContent = tab.label.replace(/^\d+\s*/, '');
      btn.append(number, name);
      btn.addEventListener('click', () => openPage(tab.id));
      buttons.append(btn);
    }
  }

  function challengeUrl(levelId: string): string {
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('challenge', levelId);
    return url.toString();
  }

  function leaveChallengeLink(nextLevel?: string): void {
    const url = new URL(window.location.href);
    const linkedLevel = url.searchParams.get('challenge');
    if (linkedLevel === null || linkedLevel === nextLevel) return;
    url.searchParams.delete('challenge');
    window.history.replaceState(window.history.state, '', url);
  }

  /** The daily result as plain text: date, tier, rewrites, streak, no drawing. */
  function dailyShareText(dateKey: string, writes: number, minWrites: number, noHints: boolean): string {
    const tier = TIERS[dailyTier(dateKey)].label;
    const streak = dateKey === todayKey() ? `连续 ${visibleStreak(save, dateKey)} 天` : '往期挑战';
    const marks = '■'.repeat(Math.max(1, Math.min(writes, 12)));
    return [
      `UNDRAWN 每日一题 ${dateKey}`,
      `${tier} · ${writes}/${minWrites} 步 · ${noHints ? '无提示' : '用了提示'}`,
      streak,
      marks,
      `来挑战同一张图纸：${challengeUrl(`d${dateKey.replace(/-/g, '')}`)}`,
    ].join('\n');
  }

  /** Clipboard with a fallback: the async API needs a secure context, and a
   *  player on a plain-HTTP host must still be able to copy their result. */
  async function copyText(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* fall through to the selection copy */ }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand('copy');
      area.remove();
      return copied;
    } catch {
      return false;
    }
  }

  // Re-selecting the active puzzle is a return to the board. Rebuilding
  // the engine session here discarded both drafts and committed steps.
  function openPage(levelId: string): void {
    audio.cue('menu');
    if (!openingMenu && !persistencePaused && state?.levelId === levelId && !state.complete) {
      setMenu(false);
      return;
    }
    const resume = attemptFor(save, levelId);
    persistencePaused = false;
    save = { ...save, started: true };
    persist();
    setMenu(false);
    turnTo(levelId);
    send({ kind: 'level', id: levelId, resume });
  }

  function openMenuDaily(date: string): void {
    const id = `d${date.replace(/-/g, '')}`;
    openPage(id);
  }

  /**
   * Colour-vision assistance, applied to everything the UI owns: the shell flag
   * (which switches the hint / pick colours in CSS) and the three drawings'
   * accents, which are inline custom properties and so need a re-tint.
   */
  function applyCvd(on: boolean): void {
    cvdOn = on;
    shell.dataset.cvd = on ? 'true' : 'false';
    for (const panel of shell.querySelectorAll<HTMLElement>('.view-panel, button[data-demo]')) {
      const view = (panel.dataset.view ?? panel.dataset.demo) as ViewKind;
      const accent = accentOf(view);
      panel.style.setProperty('--accent', accent.color);
      panel.style.setProperty('--accent-ink', accent.ink);
    }
    for (const mini of shell.querySelectorAll<HTMLElement>('.clear-view')) {
      const label = mini.querySelector('.clear-view-label')?.textContent ?? '';
      const view = label.slice(0, 1) as ViewKind;
      if (VIEW_META[view]) mini.style.setProperty('--mini-accent', accentOf(view).color);
    }
  }

  function campaignRestartNeedsConfirmation(): boolean {
    return (!!save.resume && isCampaignLevelId(save.levelId)) || !!save.shelved?.some(entry => isCampaignLevelId(entry.id))
      || save.cleared.length > 0 || Object.keys(save.best).length > 0
      || (!openingMenu && !persistencePaused && !!state?.hasChanges && isCampaignLevelId(state.levelId))
      || (save.started && isCampaignLevelId(save.levelId) && save.levelId !== '01');
  }

  function refreshMenu(): void {
    const ids = levelIds();
    const canContinue = save.started && saveLevelIsValid(save, ids);
    const needsRestartConfirmation = campaignRestartNeedsConfirmation();
    const active = document.activeElement;
    const primaryBecameAvailable = canContinue && menuContinueNode.disabled && active === menuStartNode;
    menuContinueNode.disabled = !canContinue;
    menuContinueNode.hidden = !canContinue;
    menuStartNode.hidden = canContinue;
    menuIntroNode.hidden = canContinue && !openingMenu;
    menuRestartNode.hidden = !canContinue;
    if (menuPage === 'home' && menuOpen && !menuNode.hidden && !endingOpen && !paused && !progressDialog.open
      && (primaryBecameAvailable || !menuNode.contains(active))) {
      const primary = canContinue ? menuContinueNode : menuStartNode;
      primary.focus({ preventScroll: true });
    }
    const startLabel = needsRestartConfirmation ? '重开旅程…' : '开始旅程';
    menuStartLabel.textContent = startLabel;
    menuRestartNode.textContent = startLabel;
    if (needsRestartConfirmation) menuRestartNode.setAttribute('aria-haspopup', 'dialog');
    else menuRestartNode.removeAttribute('aria-haspopup');
    menuLevelsNode.disabled = openingMenu || persistencePaused;
    const target = openingMenu ? continueLevel(save, ids) : save.levelId;
    const attempt = attemptFor(save, target);
    const replaying = save.cleared.includes(target) || (isDailyLevelId(target) && dailyCleared(save, dateKeyFromLevelId(target)));
    const progress = replaying && attempt ? ' · 重玩中' : attempt?.writes.length ? ` · 已改写 ${attempt.writes.length} 次`
      : attempt ? ' · 进行中' : '';
    menuContinueVerb.textContent = openingMenu && replaying && !attempt ? '重玩' : '继续';
    menuContinueLabel.textContent = canContinue ? levelLabel(target) + progress : '暂无进度';
    menuSoundNode.checked = !save.muted;
    menuCvdNode.checked = save.cvd;
    menuTextSizeNode.checked = save.largeText === true;
    shell.dataset.largeText = save.largeText === true ? 'true' : 'false';
    const done = ids.filter((id) => save.cleared.includes(id)).length;
    const today = todayKey();
    const streak = visibleStreak(save, today);
    const clearedToday = dailyCleared(save, today);
    menuCampaignSummaryNode.textContent = ids.length ? `${done} / ${ids.length} 关已完成` : '';
    if (ids.length === 0) {
      menuStatsNode.textContent = '正在载入关卡…';
    } else {
      // Daily streak, practice and full weeks already live in the daily card;
      // the journey keeps only its three useful campaign measures.
      menuStatsNode.replaceChildren(
        statCell('进度 ', `${done} / ${ids.length}`, ' 关'),
        statCell('无提示最优 ', String(save.flawless.length), ' 关'),
      );
    }
    menuEndingNode.hidden = !allCleared(save, ids);
    const masteryTarget = ids.find((id) => save.cleared.includes(id) && !save.flawless.includes(id))
      ?? ids.find((id) => !save.cleared.includes(id));
    menuMasteryNode.disabled = !masteryTarget;
    menuMasteryNode.textContent = masteryTarget
      ? '掌握度挑战'
      : '全部无提示最优 ✓';
    menuMasteryNode.title = masteryTarget
      ? '重玩尚未达成无提示最优的关卡'
      : '每一关都已经无提示最优完成';
    for (const btn of menuLevelListNode.querySelectorAll<HTMLButtonElement>('.menu-level')) {
      const id = btn.dataset.level ?? '';
      const cleared = save.cleared.includes(id);
      const flawless = save.flawless.includes(id);
      btn.classList.toggle('cleared', cleared);
      btn.classList.toggle('flawless', flawless);
      const pending = attemptFor(save, id);
      btn.classList.toggle('unfinished', !!pending);
      if (id === (openingMenu ? (canContinue ? target : undefined) : state?.levelId)) btn.setAttribute('aria-current', 'step');
      else btn.removeAttribute('aria-current');
      btn.title = pending ? '继续上次的对局 · 已改写 ' + pending.writes.length + ' 次' : flawless
        ? '已通关 · 最优解 · 未用提示'
        : cleared ? '已通关 · 可重玩' : '未通关 · 可直接选关';
      btn.setAttribute('aria-label', `${levelLabel(id)} · ${btn.title}`);
    }
    // The daily block is the long-term hook, so it states the day, the tier and
    // the streak rather than making the player open the page to find out.
    const [, month, day] = today.split('-');
    const tier = TIERS[dailyTier(today)];
    const theme = weeklyTheme(today);
    menuDailySummaryNode.textContent = clearedToday ? '今日已完成' : `${Number(month)}月${Number(day)}日 · ${tier.label}`;
    menuDailyLabelNode.textContent = `${Number(month)}月${Number(day)}日 · ${tier.label} · ${theme.label}`;
    menuDailyStatusNode.textContent = clearedToday
      ? `今日已完成 · 连续 ${streak} 天 · 最长 ${save.daily.bestStreak} 天`
      : streak > 0
        ? `已连续完成 ${streak} 天，今天的图纸还在等你。`
        : '每天一张新图纸，所有人解同一道题。';
    menuDailyNode.textContent = state?.levelId === `d${today.replace(/-/g, '')}` && !state.complete
      ? '返回今日一题'
      : attemptFor(save, 'd' + today.replace(/-/g, '')) ? '继续今日一题'
      : clearedToday ? '重做今日一题' : '开始今日一题';
    // The week is the rhythm behind the daily: two gentle days, three that
    // climb, two that bite. Showing it turns seven unrelated days into one
    // thing to finish, and tells a player that Saturday will be harder.
    const weekNames = ['一', '二', '三', '四', '五', '六', '日'];
    const week = weekProgress(save, today);
    const sameTheme = week.keys.every((date) => weeklyTheme(date).baseY === theme.baseY);
    const themeNote = sameTheme ? ` · ${theme.label}` : '';
    menuWeekNode.title = sameTheme
      ? `${theme.label} · ${theme.note} · 点击今天或往期日期可重玩`
      : '点击今天或往期日期可重玩';
    menuWeekNode.replaceChildren(...week.keys.map((date, i) => {
      const writes = save.daily.log[date];
      const cleared = dailyCleared(save, date);
      const mended = !cleared && save.daily.mended.includes(date);
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'week-day';
      cell.disabled = date > today;
      cell.dataset.state = cleared ? 'done' : mended ? 'mended' : date === today ? 'today' : date < today ? 'missed' : 'future';
      cell.dataset.today = date === today ? 'true' : 'false';
      cell.dataset.tier = dailyTier(date);
      const dayName = document.createElement('b');
      dayName.textContent = weekNames[i];
      const note = document.createElement('i');
      const tierLabel = TIERS[dailyTier(date)].label;
      note.textContent = cleared
        ? (Number.isInteger(writes) ? `✓ ${writes} 步` : '✓')
        : mended ? '补签' : tierLabel;
      cell.title = cleared
        ? `${date} · 已完成${Number.isInteger(writes) ? ` · ${writes} 步改写` : ''} · 点击重玩`
        : mended
          ? `${date} · 用本周补签卡补上`
          : `${date} · ${tierLabel}${date === today ? ' · 今天 · 点击开始' : ' · 往期可补玩'}`;
      if (cell.disabled) cell.title = `${date} · ${tierLabel} · 尚未开放`;
      cell.setAttribute('aria-label', cell.title);
      cell.append(dayName, note);
      cell.addEventListener('click', () => openMenuDaily(date));
      return cell;
    }));
    // The cells already carry each day's tier, so this line carries what they
    // cannot: a forgiving weekly goal, the active spatial theme, and the mend.
    const mend = save.daily.streak === 0
      ? ''
      : mendAvailable(save, today) && !mendedToday(save, today) ? ' · 补签可用' : ' · 补签已用';
    menuWeekSummaryNode.textContent = week.full
      ? `本周七题全勤${themeNote}`
      : week.goalMet
        ? `周目标已达成 · 已累计 ${week.covered}/${week.total} 天${themeNote}${mend}`
        : `周目标 ${week.covered}/${week.goal} · 漏一两天也能达成${themeNote}${mend}`;
    const archive = Array.from({ length: 14 }, (_, i) => shiftDateKey(today, -i - 1));
    menuArchiveListNode.replaceChildren(...archive.map((date) => {
      const button = document.createElement('button');
      button.type = 'button';
      const done = dailyCleared(save, date);
      button.className = done ? 'done' : '';
      button.textContent = `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}${done ? ' ✓' : ''}`;
      button.title = `${date} · ${TIERS[dailyTier(date)].label}${done ? ' · 已完成，点击重玩' : ' · 点击补玩'}`;
      button.addEventListener('click', () => openMenuDaily(date));
      return button;
    }));
    // Practice is a fixed daily set, not a slot machine: the same three pages
    // for everybody, each marked as it is cleared.
    const trio = practiceTrio(save, today);
    // Today's four puzzles already have their own buttons. Other practice
    // seeds would be unreachable after a page change without this list.
    const pending = [...(save.shelved ?? []), ...(save.resume ? [save.resume] : [])]
      .filter(({ id }) => {
        const spec = parseGeneratedLevelId(id);
        return spec?.kind === 'practice' ? !trio.ids.includes(id) : spec?.kind === 'daily' && spec.dateKey < today;
      }).reverse();
    pendingNode.hidden = !pending.length;
    pendingCount.textContent = `${pending.length} 题`;
    pendingList.replaceChildren(...pending.map(({ id, writes }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.level = id;
      const spec = parseGeneratedLevelId(id);
      const code = spec?.kind === 'practice' ? ' #' + spec.seed : '';
      button.textContent = levelLabel(id) + code;
      const progress = document.createElement('span');
      progress.textContent = writes.length ? `已改写 ${writes.length} 次` : '进行中';
      button.append(progress);
      button.addEventListener('click', () => openPage(id));
      return button;
    }));
    menuPracticeLabelNode.textContent = trio.complete
      ? `今日三题 · ${trio.count}/${trio.goal} 已完成`
      : `今日三题 · ${trio.count}/${trio.goal}`;
    (['easy', 'medium', 'hard'] as const).forEach((tier, i) => {
      const node = menuPracticeNodes[tier];
      const writes = trio.done[trio.ids[i]];
      const done = writes !== undefined;
      node.textContent = done ? `${TIERS[tier].label} ✓` : TIERS[tier].label;
      node.classList.toggle('done', done);
      if (attemptFor(save, trio.ids[i])) node.textContent = TIERS[tier].label + ' · 续';
      node.title = done
        ? `今日三题 · ${TIERS[tier].label} · 已完成，最少 ${writes} 步`
        : `今日三题 · ${TIERS[tier].label} · 今天所有人同一页`;
    });
  }

  // Both curtains are modal dialogs: Tab must stay inside while open, and
  // focus must return to the invoker on close. Without this a keyboard player
  // lands back on a hidden menu button and Tab silently restarts at the page.
  const dialogReturnFocus = new WeakMap<HTMLElement, HTMLElement>();
  function openDialog(node: HTMLElement, first: HTMLElement): void {
    const active = document.activeElement;
    if (node.hidden && active instanceof HTMLElement && active !== document.body) {
      dialogReturnFocus.set(node, active);
    }
    node.hidden = false;
    first.focus({ preventScroll: true });
    // The opening curtain is revealed during the same synchronous boot that
    // mounts the engine canvas; a focus() issued there can be dropped. Retry
    // on the next frame so a keyboard user still starts inside the dialog.
    requestAnimationFrame(() => {
      if (!node.hidden && !node.contains(document.activeElement) && first.getClientRects().length > 0) {
        first.focus({ preventScroll: true });
      }
    });
  }
  function closeDialog(node: HTMLElement, wasOpen: boolean): void {
    node.hidden = true;
    if (!wasOpen) return;
    const back = dialogReturnFocus.get(node);
    dialogReturnFocus.delete(node);
    // The invoker may live inside a curtain that just closed, and #commit is
    // disabled at level start, so neither is a reliable focus target. The 3D
    // area is always mounted; it becomes the keyboard's safe landing strip.
    if (back && back.isConnected && !back.closest('[hidden]') && !back.hasAttribute('disabled')) {
      back.focus({ preventScroll: true });
    } else worldArea.focus({ preventScroll: true });
  }
  function confirmProgressChange(invoker: HTMLButtonElement, title: string, description: string, action: () => void, destructive = true): void {
    if (paused || progressDialog.open) return;
    progressInvoker = invoker;
    confirmedProgressAction = action;
    progressTitle.textContent = title;
    progressDescription.textContent = description;
    progressConfirm.textContent = title;
    progressConfirm.dataset.kind = destructive ? 'delete' : 'merge';
    progressDialog.showModal();
    progressCancel.focus({ preventScroll: true });
  }
  function showMenuPage(page: MenuPage): void {
    menuPage = page;
    shell.toggleAttribute('data-opening', openingMenu);
    menuCard.dataset.page = page;
    menuHomeNode.hidden = page !== 'home';
    menuBackNode.hidden = page === 'home';
    for (const [key, item] of Object.entries(menuPages)) item.panel.hidden = key !== page;
    menuArchiveNode.open = false;
    pendingNode.open = false;
    menuCard.scrollTop = 0;
  }

  function backToMenuHome(): void {
    if (menuPage === 'home') return;
    const entry = menuPages[menuPage].entry;
    showMenuPage('home');
    entry.focus({ preventScroll: true });
  }

  function setMenu(open: boolean, page: MenuPage = 'home', destination?: HTMLElement): void {
    if (open) { endPaint(); toolsNode.hidePopover(); fullNoteNode.hidePopover(); }
    const wasOpen = menuOpen;
    menuOpen = open;
    if (open) {
      if (detailOpen) setDetail(false);
      showMenuPage(page);
      refreshMenu();
      const first = page === 'home'
        ? (menuContinueNode.disabled ? menuStartNode : menuContinueNode)
        : menuPages[page].heading;
      openDialog(menuNode, destination ?? first);
      if (!wasOpen) menuNode.scrollTop = 0;
      destination?.scrollIntoView({ block: 'nearest' });
    } else {
      openingMenu = false;
      menuIntroNode.textContent = menuIntroText;
      shell.removeAttribute('data-opening');
      closeDialog(menuNode, wasOpen);
    }
    renderCoach();
  }

  function setEnding(open: boolean): void {
    const wasOpen = endingOpen;
    endingOpen = open;
    if (open) {
      openDialog(endingScreenNode, endingCloseNode);
      const ids = levelIds();
      const total = ids.reduce((n, id) => n + (save.best[id] ?? 0), 0);
      // The prose counts pages too: the campaign grew twice while this sentence
      // still said "九张图纸".
      endingPagesNode.textContent = String(ids.length);
      // The finale's record is a headline plus three figures, not one sentence:
      // the numbers are what a finished campaign wants to show off.
      const headline = document.createElement('div');
      headline.className = 'ending-headline';
      headline.textContent = `${ids.length} 关全部完成`;
      endingStatsNode.replaceChildren(
        headline,
        statCell('最优改写合计 ', String(total), ' 次'),
        statCell('留有成绩 ', String(Object.keys(save.best).length), ' 关'),
        statCell('无提示最优 ', String(save.flawless.length), ' 关'),
      );
    } else closeDialog(endingScreenNode, wasOpen);
  }

  /** A short, non-blocking page turn between worlds. It never swallows input.
   *  The CSS carries the whole motion (sheet fade + a light that climbs from
   *  the lower edge and leaves through the top), so this only arms and disarms.
   *  `token` names the page being turned to: a click starts the turn at once,
   *  and the engine's reply for that same switch must not restart it. */
  function playTransition(token: string): void {
    if (motionQuery.matches || turnOff) return;
    if (token === turnToken && transitionTimer) return;
    turnToken = token;
    if (transitionTimer) window.clearTimeout(transitionTimer);
    // Re-arm even when two level changes land inside one turn: a bare
    // classList.add() would leave the light frozen half-way up the page.
    transitionNode.classList.remove('show');
    void transitionNode.offsetWidth;
    transitionNode.classList.add('show');
    transitionTimer = window.setTimeout(() => {
      transitionTimer = 0;
      transitionNode.classList.remove('show');
    }, PAGE_TURN_MS);
  }

  /** The player asked for another page. The turn starts on the click, not on
   *  the engine's reply, which arrives a third of a second later. */
  function turnTo(levelId: string): void {
    if (!levelId) return;
    if (state?.levelId === levelId) { resetAttempt(); return; }
    leaveChallengeLink(levelId);
    playTransition(levelId);
  }

  /** Cross-cutting reactions to a fresh snapshot: interaction reset, progress,
   *  audio cues and the transition veil. Hoisted for the message handler. */
  function onStateChanged(): void {
    const s = state!;
    const changedLevel = prevLevel !== '' && s.levelId !== prevLevel;
    const levelChanged = s.levelId !== prevLevel;
    if (levelChanged) {
      resetInteractionState();
      resetAttempt();
      scrollNode.scrollTop = 0;
      focusOverride = undefined;
      mobileView = (['F', 'T', 'S'] as const).find((view) => s.views[view].editable.length) ?? 'F';
    }
    if (s.resumedHints !== undefined) hintsUsed = s.resumedHints;
    if (changedLevel) { playTransition(s.levelId); audio.cue('level'); }
    const arrived = s.residents.filter((r) => r.arrived).length;
    if (!changedLevel && prevLevel !== '' && arrived > prevArrived) audio.cue('arrive');
    if (prevConflict === 0 && s.conflicts.length > 0) audio.cue('conflict');
    // The logical clear is committed before the walking animation settles;
    // record it now, but hold the ending curtain until the scene is calm.
    if (s.complete && !prevComplete && !persistencePaused && !menuOpen) {
      const ids = s.levelTabs.map((t) => t.id);
      const was = allCleared(save, ids);
      save = recordClearWithPar(
        { ...save, started: true, levelId: s.levelId, resume: undefined }, s.levelId, s.writes,
        s.writes <= s.minWrites, hintsUsed === 0, todayKey(),
      );
      persist();
      audio.cue('clear');
      if (!was && allCleared(save, ids) && !quickPlay) {
        if (animating) endingPending = true;
        else setEnding(true);
      }
    }
    prevComplete = s.complete;
    prevConflict = s.conflicts.length;
    prevArrived = arrived;
    prevLevel = s.levelId;
    // The menu is a choice point: while it is open, the engine's fresh L01
    // must NEVER overwrite the saved level. Only a session the player has
    // actually started tracks subsequent level changes.
    if (!persistencePaused && !menuOpen && save.started && s.levelId !== save.levelId) {
      save = changePage(save, s.levelId);
      persist();
    }
    rememberAttempt();
    if (menuOpen) refreshMenu();
  }

  /** Transient animation feedback. It carries no game state and must never
   *  grow the fixed dock, hence a floating card in the 3D area. */
  function renderAnimation(data: AnimationPhase): void {
    const active = data.phase !== 'settled';
    const wasActive = animating;
    animating = active;
    animNode.hidden = !active;
    animNode.dataset.phase = data.phase;
    // Only the opt-in debug channel writes test coordinates into the DOM;
    // a normal session never produces this dataset write.
    if (telemetry) {
      animNode.dataset.pos = data.telemetry
        ? `${data.telemetry.x},${data.telemetry.z}` : '';
    }
    progressNode.classList.toggle('walking', data.phase === 'walking');
    // Re-render the HUD only when the animation starts or settles. Per-frame
    // phase reports must NOT rebuild the three drawing editors.
    if (wasActive !== active && state) render();
    if (!active) {
      animTextNode.textContent = '';
      // The final clear was recorded when the state arrived; only raise the
      // ending curtain once the residents have actually stopped walking.
      if (endingPending) { endingPending = false; setEnding(true); }
      return;
    }
    const names = data.moving.map((id) => id.toUpperCase()).join('、');
    animTextNode.textContent = data.phase === 'walking'
      ? names ? `居民 ${names} 正在前往终点` : state?.complete ? '居民抵达终点！' : '居民正在前往终点'
      : data.voxels > 0 ? `正在改写 ${data.voxels} 个方块` : '改写完成';
  }

  function viewDims(view: ViewKind): [number, number] {
    const [sx, sy, sz] = state!.size;
    return view === 'F' ? [sx, sy] : view === 'T' ? [sx, sz] : [sz, sy];
  }

  const setReadout = (text: string): void => {
    readoutNode.textContent = text;
    readoutNode.classList.toggle('active', text !== READOUT_DEFAULT);
  };

  /**
   * Choose a layout and one pixel size that let all three drawings fit the
   * sidebar at once: a = three in a row, b = F/S above T, c = stacked. The
   * candidate with the largest affordable pixel wins, so small levels get
   * comfortable targets instead of stretching cells to fill the rail.
   */
  function chooseLayout(): { layout: 'a' | 'b' | 'c' | 'd'; cell: number } {
    if (singleSheet()) {
      const [cols, rows] = viewDims(mobileView);
      const W = Math.max(120, viewsHost.clientWidth - 4);
      const headings = preludeNode.offsetHeight + (verticalTabs() ? 0 : mobileViewsNode.offsetHeight);
      const solved = state?.complete && !animating;
      // Once solved, cells are read-only. Keep every row as a preview,
      // leaving space for both the finish and its actions on short screens.
      const reserved = solved ? (innerHeight < 610 ? 86 : innerHeight < 720 ? 110 : 150) : 0;
      const world = solved ? Math.max(180, Math.round(innerHeight * .35)) : worldShare(rows);
      const H = mobileFocus()
        ? Math.max(90, innerHeight - world - headings - dockNode.offsetHeight - 36 - reserved)
        : Math.max(78, scrollNode.clientHeight - headings - (solved ? 87 : 12));
      // Include the panel, grid borders and the coordinate column. WebKit
      // can clip a max-content panel at the last column before the overflow pass.
      const fixedW = 2 * (6 + 1 + 4 + 1) + 15 + cols * 2;
      const fixedH = 20 + 2 * 4 + 13 + (rows + 1) * 2 + 10;
      const cell = Math.max(solved ? 12 : mobileFocus() ? phoneCellMin() : CELL_MIN, Math.min(MOBILE_CELL_MAX,
        Math.floor(Math.min((W - fixedW) / cols, (H - fixedH) / rows))));
      return { layout: 'c', cell };
    }
    const [cf, rf] = viewDims('F');
    const [ct, rt] = viewDims('T');
    const [cs, rs] = viewDims('S');
    const compact = window.innerHeight <= 680 || shell.dataset.board === 'wide';
    const LABEL_COL = 15, LABEL_ROW = 13, GAP = compact ? 2 : 3, HEAD = compact ? 20 : 24, PGAP = compact ? 9 : 14;
    // Count both frames: panel padding + border and grid padding + border.
    // A missing 24px per sheet could crop the rightmost column on resize.
    const panelFrame = compact ? 2 * (5 + 1 + 4 + 1) : 2 * (8 + 1 + 6 + 1);
    const columnGap = PGAP;
    const fixedW = (cols: number) => panelFrame + LABEL_COL + cols * GAP;
    const fixedH = (rows: number) => HEAD + panelFrame + LABEL_ROW + (rows + 1) * GAP;
    const W = Math.max(120, viewsHost.clientWidth - 4);
    const H0 = Math.max(120, scrollNode.clientHeight - preludeNode.offsetHeight - 12);
    // In the tutorial, line up the labels and put the single editable
    // sheet first. This also leaves room for the pointer above the grid.
    const firstRoom = H0 - (state?.complete && !animating ? 140 : 0);
    if (state?.levelId === '01' && firstRoom >= 320 && W >= 300) {
      return { layout: 'c', cell: Math.min(58, Math.floor((firstRoom - 225) / 3), Math.floor((W - 175) / 3)) };
    }
    type Layout = 'a' | 'b' | 'c' | 'd';
    interface Candidate {
      layout: Layout;
      fw: number; cw: number; fh: number; ch: number;
      /** A second column with its own height budget (layout d's T sheet). */
      fh2?: number; ch2?: number;
    }
    const candidates: Candidate[] = [
      {
        layout: 'a',
        fw: fixedW(cf) + fixedW(ct) + fixedW(cs) + 2 * columnGap, cw: cf + ct + cs,
        fh: Math.max(fixedH(rf), fixedH(rt), fixedH(rs)), ch: Math.max(rf, rt, rs),
      },
      {
        layout: 'b',
        fw: Math.max(fixedW(cf) + fixedW(cs) + columnGap, fixedW(ct)), cw: Math.max(cf + cs, ct),
        fh: Math.max(fixedH(rf), fixedH(rs)) + fixedH(rt) + PGAP, ch: Math.max(rf, rs) + rt,
      },
      {
        layout: 'c',
        fw: Math.max(fixedW(cf), fixedW(ct), fixedW(cs)), cw: Math.max(cf, ct, cs),
        fh: fixedH(rf) + fixedH(rt) + fixedH(rs) + 2 * PGAP, ch: rf + rt + rs,
      },
      {
        // F over S in the left column, T alone on the right. This is the shape
        // a 7x2 / 7x7 page wants: one row of three spends the rail's width on
        // cells it cannot afford, and b leaves a blank rectangle beside a
        // spanning T. Two height budgets, because the columns are independent.
        layout: 'd',
        fw: Math.max(fixedW(cf), fixedW(cs)) + columnGap + fixedW(ct), cw: Math.max(cf, cs) + ct,
        fh: fixedH(rf) + fixedH(rs) + PGAP, ch: rf + rs,
        fh2: fixedH(rt), ch2: rt,
      },
    ];
    const fitOf = (c: Candidate, H: number): number => Math.min(
      (W - c.fw) / c.cw,
      (H - c.fh) / c.ch,
      c.fh2 === undefined ? Infinity : (H - c.fh2) / (c.ch2 ?? 1),
    );
    const overflowOf = (c: Candidate, cell: number, H: number): number =>
      Math.max(0, c.fw + c.cw * cell - W)
      + Math.max(0, c.fh + c.ch * cell - H)
      + (c.fh2 === undefined ? 0 : Math.max(0, c.fh2 + (c.ch2 ?? 1) * cell - H));
    // Rank by what actually fits after clamping the pixel size. A layout whose
    // cells would spill sideways or below the dock loses, even if it looked
    // best before clamping. Ties prefer larger cells, then a single row of
    // three so the three views share one sight line, then the two-column
    // arrangements (d leaves no hole, b does), then the stack.
    const priority: Record<Layout, number> = { a: 0, d: 1, b: 2, c: 3 };
    const cellMax = Math.max(cf, ct, cs, rf, rt, rs) <= 4 ? CELL_MAX_SMALL : CELL_MAX;
    const bestFor = (reserve: number) => {
      const H = Math.max(120, H0 - reserve);
      const scored = candidates.map((c) => {
        const cell = Math.max(CELL_MIN, Math.min(cellMax, Math.floor(fitOf(c, H))));
        return { layout: c.layout, cell, overflow: overflowOf(c, cell, H) };
      });
      scored.sort((x, y) => x.overflow - y.overflow
        || y.cell - x.cell
        || priority[x.layout] - priority[y.layout]);
      return scored[0];
    };
    // The working drawings own the rail until the closing summary appears.
    const reserve = state?.complete && !animating ? Math.min(174, Math.floor(H0 * 0.32)) : 8;
    const best = bestFor(reserve);
    return { layout: best.layout, cell: best.cell };
  }

  function renderGuide(): void {
    const s = state!;
    guideNode.hidden = s.complete || animating || !feedbackNode.hidden;
    if (guideNode.hidden) return;
    const first = s.levelId === '01';
    guideNode.textContent = s.hasChanges ? '确认预览后，改写世界'
      : first ? '点亮虚线格，补上缺失的桥面'
      : s.writes === 0 && s.intro ? s.intro
      : ruleFacts(s).points.at(-1) ?? '三张图纸同时点亮，方块才会出现';
  }

  /**
   * The opening guide points at the real controls instead of describing them: a
   * first-time player has to FIND the dashed cell and the commit button, and a
   * list in the corner does not say where those are. It runs on the first page
   * only, steps aside the moment the first rewrite lands (the world answers for
   * itself then), and never returns once it has been finished or dismissed.
   * Purely visual — every part is `pointer-events: none`, so it can never
   * swallow the click it is asking for.
   */
  function renderCoach(): void {
    const s = state;
    if (!s) return;
    if (!openingMenu && !persistencePaused && s.levelId === '01' && s.complete && !save.coach) {
      // Finishing the first page IS the tutorial: it never comes back.
      save = { ...save, coach: true };
      persist();
    }
    const show = s.levelId === '01' && !s.complete && !save.coach && !hintSentence() && !menuOpen && !detailOpen && s.writes === 0
      && (!singleSheet() || (s.hasChanges || mobileView === 'F')) && !(mobileFocus() && worldExpanded);
    coachNode.hidden = !show;
    // Reserve a lane above the controls for the second tutorial step.
    const lane = show ? 'open' : 'closed';
    if (shell.dataset.coach !== lane) {
      shell.dataset.coach = lane;
      if (mobileFocus()) fitMobileSplit();
    }
    if (!show) return;
    const step = s.hasChanges ? 1 : 0;
    const targets = step === 0
      ? [...shell.querySelectorAll<HTMLElement>('.pixel.editable:not(.on)')]
      : [commitNode];
    const shellRect = shell.getBoundingClientRect();
    const rects = targets
      .map((node) => node.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    if (rects.length === 0) {
      // The dashed cell sits on a sheet this layout is not showing (a phone
      // shows one sheet at a time); the guide card carries the step instead.
      coachNode.hidden = true;
      if (shell.dataset.coach !== 'closed') {
        shell.dataset.coach = 'closed';
      }
      return;
    }
    const pad = 6;
    const left = Math.min(...rects.map((r) => r.left)) - shellRect.left - pad;
    const top = Math.min(...rects.map((r) => r.top)) - shellRect.top - pad;
    const width = Math.max(...rects.map((r) => r.right)) - shellRect.left + pad - left;
    const height = Math.max(...rects.map((r) => r.bottom)) - shellRect.top + pad - top;
    coachRingNode.style.left = `${left}px`;
    coachRingNode.style.top = `${top}px`;
    coachRingNode.style.width = `${width}px`;
    coachRingNode.style.height = `${height}px`;

    coachStepNode.textContent = `${step + 1}/2`;
    if (step === 0) {
      const first = targets[0];
      const label = `${first.dataset.view}(${first.dataset.a},${first.dataset.b})`;
      coachTextNode.textContent = singleSheet() ? `点亮虚线格 ${label}` : `点亮虚线格 ${label} 搭桥`;
    } else {
      coachTextNode.textContent = singleSheet() ? '点「改写世界」搭桥' : '点「改写世界」，让居民过桥';
    }
    // Measure AFTER the text lands, then place the tip where it covers as
    // little of what the player can click or read as possible. EVERY button in
    // the shell counts — the dock's controls, the sheet's cells, the sheet tabs,
    // the top-right actions — plus the dock's status rows, the readout the
    // player is being told to watch. The coach's own dismissal button is part
    // of the tip, so it must never count as an obstacle.
    const gap = 10;
    const edge = 8;
    const obstacles = [...shell.querySelectorAll<HTMLElement>('button, .dock .status, #action-note, .view-head, .objective, .pixel-grid')]
      .filter((node) => !coachNode.contains(node))
      .map((node) => {
        const r = node.getBoundingClientRect();
        // A locked cell cannot be clicked and the commit button is the NEXT
        // step's target, so both are weighed rather than banned: covering a
        // disabled cell is a blemish, covering the next control is a bug.
        const weight = node === commitNode ? 4 : (node as HTMLButtonElement).disabled ? 0.2 : 1;
        return {
          left: r.left - shellRect.left,
          top: r.top - shellRect.top,
          right: r.right - shellRect.left,
          bottom: r.bottom - shellRect.top,
          weight,
        };
      })
      .filter((o) => o.right > o.left && o.bottom > o.top);
    const cost = (x: number, y: number, w: number, h: number): number =>
      obstacles.reduce((sum, o) => {
        const ox = Math.min(x + w, o.right) - Math.max(x, o.left);
        const oy = Math.min(y + h, o.bottom) - Math.max(y, o.top);
        return sum + (ox > 0 && oy > 0 ? ox * oy * o.weight : 0);
      }, 0);
    type TipSpot = { side: 'below' | 'above' | 'right' | 'left'; x: number; y: number; w: number; h: number; cost: number };
    const place = (): TipSpot => {
      const w = coachTipNode.offsetWidth;
      const h = coachTipNode.offsetHeight;
      // Keep the callout over its target rather than against the edge of a
      // narrow phone. Clamp only when the centred position would overflow.
      // Clamping is what makes a spot legal, so it happens BEFORE the bounds
      // test below — an unclamped spot next to the shell's edge used to be
      // rejected outright, which pushed the tip onto the dock.
      const minX = Math.max(edge, scrollNode.getBoundingClientRect().left - shellRect.left + edge);
      const clampX = (x: number): number => Math.max(minX, Math.min(x, shellRect.width - w - edge));
      const clampY = (y: number): number => Math.max(edge, Math.min(y, shellRect.height - h - edge));
      const mid = top + height / 2 - h / 2;
      const centred = clampX(left + (width - w) / 2);
      // Step two points at Commit. Its callout must clear the entire
      // draft bar, including the counter on the left.
      const above = step === 1 && !draftToolsNode.hidden
        ? dockNode.getBoundingClientRect().top - shellRect.top : top;
      const spots: TipSpot[] = [
        { side: 'below', x: centred, y: top + height + gap, w, h, cost: 0 },
        { side: 'above', x: centred, y: above - gap - h, w, h, cost: 0 },
        { side: 'right', x: left + width + gap, y: clampY(mid), w, h, cost: 0 },
        { side: 'left', x: left - gap - w, y: clampY(mid), w, h, cost: 0 },
      ];
      if (step === 0 && viewsHost.classList.contains('tutorial')) {
        spots.unshift({ side: 'above', x: centred,
          y: viewsHost.getBoundingClientRect().top - shellRect.top - gap - h, w, h, cost: 0 });
      }
      for (const spot of spots) {
        // A spot that leaves the shell is not a spot at all; the rest are
        // ranked by what they would hide. The side lanes are NOT clamped in x:
        // one that does not fit would have to sit on the ring itself.
        spot.cost = spot.x < minX - 0.5 || spot.x + w > shellRect.width - edge + 0.5
          || spot.y < edge - 0.5 || spot.y + h > shellRect.height - edge + 0.5
          ? Number.POSITIVE_INFINITY
          : cost(spot.x, spot.y, w, h);
      }
      return spots.reduce((best, spot) => (spot.cost < best.cost ? spot : best));
    };
    coachTipNode.style.maxWidth = '';
    let spot = place();
    if (spot.cost > 0) {
      // A phone's editor has no spare row under or over the sheet, so the tip
      // often has to share the sheet's rows. Rather than accept that, try the
      // lanes that ARE free: the room beside the ring, and the room to the left
      // of each control the best spot would hide. Widest first, the cheapest
      // placement wins, and the tip only stays narrowed when narrowing helped.
      const rooms = new Set<number>([
        Math.max(left - gap - edge, shellRect.width - (left + width + gap) - edge),
      ]);
      for (const o of obstacles) {
        if (o.top >= spot.y + spot.h || o.bottom <= spot.y || o.left <= spot.x) continue;
        rooms.add(o.left - spot.x - gap);
      }
      let bestWidth = '';
      for (const room of [...rooms].filter((r) => r >= 150).sort((a, b) => b - a)) {
        const maxWidth = `${Math.floor(Math.min(360, room))}px`;
        coachTipNode.style.maxWidth = maxWidth;
        const narrowed = place();
        if (narrowed.cost < spot.cost) {
          spot = narrowed;
          bestWidth = maxWidth;
        }
      }
      coachTipNode.style.maxWidth = bestWidth;
    }
    const tipLeft = Math.max(edge, Math.min(spot.x, shellRect.width - spot.w - edge));
    const tipTop = Math.max(edge, Math.min(spot.y, shellRect.height - spot.h - edge));
    coachTipNode.style.left = `${tipLeft}px`;
    coachTipNode.style.top = `${tipTop}px`;
    // A callout, not a floating label: the tip carries a pointer aimed at the
    // ring's centre, so it reads as attached to the thing it asks for even when
    // it had to move aside to keep the next control clear. A pseudo-element
    // leaves the tip's own box (and every measurement of it) untouched.
    coachTipNode.dataset.side = spot.side;
    if (spot.side === 'below' || spot.side === 'above') {
      const arrow = Math.max(12, Math.min(spot.w - 20, left + width / 2 - tipLeft - 5));
      coachTipNode.style.setProperty('--tip-arrow', `${arrow}px`);
    } else {
      const arrow = Math.max(10, Math.min(spot.h - 18, top + height / 2 - tipTop - 5));
      coachTipNode.style.setProperty('--tip-arrow-y', `${arrow}px`);
    }
  }

  /**
   * STRUCTURE vs STATE. A 7x7 level has ~140 pixel buttons with three listeners
   * each. Rebuilding all of them on every state message (every click, every
   * animation boundary, every resize frame) both wastes work and throws away
   * the keyboard focus. Structure is rebuilt only when the level, layout or
   * cell size changes; ON/OFF and ineffective markers are class/attribute
   * updates on the cached buttons.
   */
  let structureKey = '';
  const pixelNodes = new Map<string, HTMLButtonElement>();
  let panelsCache: Partial<Record<ViewKind, HTMLElement>> = {};

  function structureSignature(layout: string, cell: number): string {
    const s = state!;
    return [
      s.levelId, s.size.join('x'), layout, cell,
      ...(['F', 'T', 'S'] as const).map((v) => [
        s.views[v].editable.join('/'), s.views[v].locked.join('/'), s.views[v].fixedOn.join('/'),
      ].join('|')),
    ].join('~');
  }

  function pixelTitle(pixel: HTMLButtonElement, on: boolean, ineffective: boolean): string {
    if (pixel.dataset.fixedOn === 'true') return '固定开启 · 锁定，不可修改';
    if (pixel.dataset.editable !== 'true' && pixel.dataset.locked === 'true') {
      return '固定关闭 · 锁定，不可修改';
    }
    if (ineffective) return '已开启，但其他视图尚未满足条件';
    return on ? '已开启 · 点击关闭' : '已关闭 · 点击开启';
  }

  /** Cheap per-state update: no DOM creation, no focus loss. Attribute writes
   *  are guarded by the current value, so a snapshot that changes one pixel
   *  does not dirty the accessibility tree of the other ~140 buttons. */
  function updatePixelStates(): void {
    const s = state!;
    const ineffective = new Set(s.ineffective);
    const conflicts = new Set(conflictTargets(s).map(t => t.view + ':' + t.cell));
    const cells: Record<ViewKind, Set<string>> = {
      F: new Set(s.views.F.cells), T: new Set(s.views.T.cells), S: new Set(s.views.S.cells),
    };
    for (const [id, pixel] of pixelNodes) {
      const [view, key] = id.split(':') as [ViewKind, string];
      const on = cells[view].has(key);
      const editable = pixel.dataset.editable === 'true';
      const bad = on && editable && ineffective.has(`${view}:${key}`);
      pixel.classList.toggle('on', on);
      pixel.classList.toggle('ineffective', bad);
      const conflict = editable && conflicts.has(id);
      pixel.toggleAttribute('data-conflict', conflict);
      if (editable) {
        if (pixel.disabled !== s.complete) pixel.disabled = s.complete;
        const pressed = on ? 'true' : 'false';
        if (pixel.getAttribute('aria-pressed') !== pressed) pixel.setAttribute('aria-pressed', pressed);
      }
      const title = s.complete && editable ? `${on ? '已开启' : '已关闭'} · 已通关，撤销后可修改`
        : (conflict ? '涉及冲突 · ' : '') + pixelTitle(pixel, on, bad);
      if (pixel.title !== title) pixel.title = title;
      const label = `${view}(${key}) ${title}`;
      if (pixel.getAttribute('aria-label') !== label) pixel.setAttribute('aria-label', label);
    }
    applyHintMarks();
  }

  /**
   * The hint is advice about the COMMITTED world, so it survives draft edits
   * (toggling a cell does not change what the next rewrite should be) and dies
   * with the next rewrite, undo, reset or level change — exactly when the
   * advice it was based on stops being true.
   *
   * It is also TIERED. A hint that hands over the answer on the first press
   * removes the reason to play the page, so a press only ever buys the NEXT
   * tier: 1 says what the rewrite is for and which drawings it touches, 2 rings
   * the cells without saying which way they move, 3 names the exact changes.
   */
  type HintTier = 0 | 1 | 2 | 3;
  interface HintState {
    cells: readonly HintCell[];
    remaining: number;
    effect: { advanced: readonly string[]; arrived: readonly string[] };
    writes: number;
    levelId: string;
  }
  let hint: HintState | undefined;
  /** How much of the current hint has been revealed; 0 = nothing asked yet. */
  let hintTier: HintTier = 0;
  /** A request is in flight: the answer arrives as a message, not a return. */
  let hintPending = false;
  /** Presses that revealed new information during THIS attempt. It feeds the
   *  clear card and the flawless record, so a restart must zero it. */
  let hintsUsed = 0;
  /** The "there is nothing to hint" line; the tiered sentence is derived. */
  let hintText = '';

  /**
   * 3D -> drawings: the voxel under the pointer and the three cells that
   * authorise it. Hovering a cell already lights its 3D column; this is the
   * other half, so a player can read a block back to the sheets that made it
   * and learn the intersection rule from the world itself.
   */
  let pickedVoxel: string | null = null;
  /** True when a tap holds the current pick instead of the pointer. */
  let pickPinned = false;
  /** Was the pin made by a finger? A phone has no Escape to offer. */
  let pickByTouch = false;
  const pickNoteNode = el<HTMLElement>('#pick-note');

  function applyPick(voxel: string | null, pinned = false): void {
    pickedVoxel = voxel;
    pickPinned = pinned && !!voxel;
    const wanted = new Set<string>();
    if (voxel) {
      const parts = voxel.split(',').map(Number);
      if (parts.length === 3 && parts.every((n) => Number.isInteger(n))) {
        const [x, y, z] = parts;
        // V(x,y,z) = F(x,y) ∧ T(x,z) ∧ S(z,y): the block's three authors.
        for (const { view, cell } of projections([x, y, z])) wanted.add(view + ':' + cell);
        // Fixed platforms exist independently of the drawings. A projection
        // can be locked off and the platform will still be there.
        const kind = state?.fixedVoxels.includes(voxel) ? '固定平台'
          : state?.previewRemoved.includes(voxel) ? '即将移除'
            : state?.previewAdded.includes(voxel) ? '预览新增' : '可改写方块';
        const note = `${kind} · F(${x},${y}) · T(${x},${z}) · S(${z},${y})`;
        pickNoteNode.textContent = note + (!pickPinned ? '' : mobileFocus() || pickByTouch
          ? ' · 已固定，再点取消' : ' · 已固定，再点或按 Esc 取消');
      }
    }
    if (wanted.size === 0) pickNoteNode.textContent = '';
    pickNoteNode.hidden = wanted.size === 0;
    pickNoteNode.dataset.pinned = pickPinned ? 'true' : 'false';
    for (const [id, pixel] of pixelNodes) {
      if (wanted.has(id)) pixel.dataset.pick = pickPinned ? 'pinned' : 'true';
      else delete pixel.dataset.pick;
    }
  }

  /** Is a voxel still drawn? The committed world plus what the draft adds and
   *  the shells of what it would remove. */
  function voxelStillDrawn(key: string): boolean {
    return !!state && (state.voxels.includes(key)
      || state.previewAdded.includes(key) || state.previewRemoved.includes(key));
  }

  function clearHint(): void {
    hint = undefined;
    hintText = '';
    hintTier = 0;
    hintPending = false;
  }

  // The solver works from committed drawings. Compare its target against
  // the live draft, including unrelated strokes that need to be reversed.
  function remainingHintCells(): HintCell[] {
    if (!hint?.cells.length) return [];
    const key = (c: HintCell) => `${c.view}:${c.a},${c.b}`;
    const pending = new Map(hint.cells.map(c => [key(c), c]));
    for (const c of state?.draftCells ?? []) {
      if (!pending.delete(key(c))) pending.set(key(c), { ...c, on: !c.on });
    }
    return [...pending.values()];
  }

  /** Ring what the CURRENT tier reveals: the whole drawing at tier 1, the
   *  cells without a direction at tier 2, the exact changes at tier 3. */
  function applyHintMarks(): void {
    const wanted = new Map<string, 'cell' | 'on' | 'off'>();
    const views = new Set<ViewKind>();
    const pending = remainingHintCells();
    if (hint && hintTier >= 2) {
      for (const c of pending) {
        views.add(c.view);
        wanted.set(`${c.view}:${c.a},${c.b}`, hintTier >= 3 ? (c.on ? 'on' : 'off') : 'cell');
      }
    } else if (hint && hintTier === 1) {
      for (const c of pending) views.add(c.view);
    }
    for (const [id, pixel] of pixelNodes) {
      const mark = wanted.get(id) ?? '';
      if (pixel.dataset.hint !== mark) {
        if (mark) pixel.dataset.hint = mark; else delete pixel.dataset.hint;
      }
    }
    // Tier 1 points at a DRAWING, never at a cell: the player still has to
    // find the cells themselves, which is the whole point of the first press.
    for (const panel of viewsHost.querySelectorAll<HTMLElement>('.view-panel')) {
      const view = panel.dataset.view as ViewKind;
      if (hint && hintTier === 1 && views.has(view)) panel.dataset.hint = 'true';
      else delete panel.dataset.hint;
    }
    // Mark the tab too. A highlighted hidden panel cannot tell a phone
    // player which drawing to open.
    for (const tab of mobileViewsNode.querySelectorAll<HTMLButtonElement>('button')) {
      const view = tab.dataset.view as ViewKind;
      const marked = views.has(view);
      tab.toggleAttribute('data-hint', marked);
      const conflict = !!viewsHost.querySelector(`.pixel[data-view="${view}"][data-conflict]`);
      tab.toggleAttribute('data-conflict', conflict);
      tab.setAttribute('aria-label', VIEW_META[view].name + (conflict ? '，涉及冲突' : '') + (marked ? '，有提示' : ''));
      if (singleSheet()) renderTabPreview(tab, view);
    }
  }

  // A drawing stays legible at a glance even when another tab is active.
  // One small SVG per tab; never clone focusable controls from the full grid.
  function renderTabPreview(tab: HTMLElement, view: ViewKind): void {
    if (!state) return;
    const [cols, rows] = viewDims(view);
    const { cells, editable } = state.views[view];
    const sig = [state.levelId, cvdOn, cells.join('/'), state.conflicts.join('/')].join('|');
    if (tab.dataset.preview === sig) return;
    tab.dataset.preview = sig;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', `0 0 ${cols * 4} ${rows * 4}`);
    const active = new Set(cells);
    const open = new Set(editable);
    const color = accentOf(view).color;
    for (let a = 0; a < cols; a++) for (let b = 0; b < rows; b++) {
      const key = `${a},${b}`;
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', String(4 * a));
      rect.setAttribute('y', String(4 * (rows - 1 - b)));
      rect.setAttribute('width', '3.4');
      rect.setAttribute('height', '3.4');
      rect.setAttribute('rx', '0.5');
      const cell = pixelNodes.get(`${view}:${key}`);
      const fill = cell?.hasAttribute('data-conflict') ? '#AD3341' : active.has(key) ? color
        : open.has(key) ? '#D49C4D' : '#DDDCD6';
      rect.setAttribute('fill', fill);
      svg.appendChild(rect);
    }
    tab.querySelector('svg')?.remove();
    tab.prepend(svg);
  }

  /** The sentence for the current tier, or '' when no hint is showing. */
  function hintSentence(): string {
    if (!hint) return '';
    if (!hint.cells.length) return hintText;
    const pending = remainingHintCells();
    if (!pending.length) return '已按提示画好，点击「改写世界」继续';
    const names = [...new Set(pending.map((c) => VIEW_META[c.view].name))];
    const tail = `还需 ${hint.remaining} 次改写`;
    if (hintTier === 1) {
      const who = (ids: readonly string[]) => ids.map((id) => `居民 ${id.toUpperCase()}`).join('、');
      const effect = hint.effect.arrived.length
        ? `${who(hint.effect.arrived)} 抵达终点`
        : hint.effect.advanced.length
          ? `${who(hint.effect.advanced)} 会前进`
          : '会多出一条通路';
      return `思路 1/3：这一步要动 ${names.join('、')}；改完后${effect}（${tail}）`;
    }
    if (hintTier === 2) {
      return `定位 2/3：圈出的 ${pending.length} 格还要调整（${tail}）`;
    }
    return `答案 3/3：${pending
      .map((c) => `${c.on ? '点亮' : '关闭'} ${c.view}(${c.a},${c.b})`)
      .join('、')}（${tail}）`;
  }

  /** Keep a recoverable draft, including undo history and hint use. */
  function rememberAttempt(): void {
    if (!state || openingMenu || persistencePaused || !save.started || save.levelId !== state.levelId) return;
    const resume = state.checkpoint && !state.complete && (state.writes || state.hasChanges || state.canUndoDraft || hintsUsed)
      ? { ...state.checkpoint, hints: hintsUsed } : undefined;
    if (!resume && !save.resume) return;
    // A palette sync or camera message can repeat an identical snapshot.
    if (sameCheckpoint(resume, save.resume)) return;
    save = { ...save, resume };
    saveLocally();
  }

  function pressHint(): void {
    if (hintBtn.disabled || hintPending) return;
    audio.cue('menu');
    if (hint && hint.cells.length) {
      // The engine cannot have a better answer until the world changes, so a
      // further press only reveals the next tier — no second round trip.
      if (hintTier < 3) {
        hintTier = (hintTier + 1) as HintTier;
        hintsUsed += 1;
        rememberAttempt();
        applyHintMarks();
        renderLiveState();
      }
      return;
    }
    hintPending = true;
    renderLiveState();
    send({ kind: 'hint' });
  }

  /** A restart is a new attempt: the hints of the old one no longer count
   *  against a flawless clear of this page. */
  function resetAttempt(): void {
    clearHint();
    hintsUsed = 0;
    liveRenderKey = '';
  }

  function pressReset(): void {
    if (!state || animating || paused) return;
    const reset = () => {
      audio.cue('reset');
      resetAttempt();
      send({ kind: 'reset' });
    };
    if (!state.complete && (state.writes || state.canUndoDraft || state.hasChanges)) {
      // The popover closes before a modal can take focus. Restore keyboard
      // users to the originating cell or to the permanent tools button.
      const active = document.activeElement;
      const origin = active instanceof HTMLButtonElement && !toolsNode.contains(active) ? active : moreNode;
      toolsNode.hidePopover();
      confirmProgressChange(origin, '重置本关', '将清除本次尝试的草稿、改写和撤销记录。已获得的成绩会保留。', reset);
      return;
    }
    reset();
  }

  function applyHint(data: HintMessage): void {
    if (!state || !hintPending) return;
    hintPending = false;
    if (!data.cells.length) {
      // Solved, or no solution within the search depth: say so instead of
      // leaving the player waiting for a ring that will never arrive.
      hint = {
        cells: [], remaining: 0, effect: { advanced: [], arrived: [] },
        writes: state.writes, levelId: state.levelId,
      };
      hintText = state.complete ? '本关已通关' : '这一步没有可用提示';
      hintTier = 0;
      renderLiveState();
      return;
    }
    hint = {
      cells: data.cells,
      remaining: data.remaining,
      effect: data.effect ?? { advanced: [], arrived: [] },
      writes: state.writes,
      levelId: state.levelId,
    };
    hintTier = 1;
    hintsUsed += 1;
    rememberAttempt();
    audio.cue('menu');
    applyHintMarks();
    renderLiveState();
  }

  function buildStructure(layout: 'a' | 'b' | 'c' | 'd', cell: number): void {
    const active = document.activeElement as HTMLElement | null;
    const focusKey = active?.classList.contains('pixel')
      ? `${active.dataset.view}:${active.dataset.a},${active.dataset.b}` : null;
    viewsHost.replaceChildren();
    pixelNodes.clear();
    viewsHost.className = `layout-${layout}`;
    shell.style.setProperty('--cell', `${cell}px`);
    const placement: Record<'a' | 'b' | 'c' | 'd', Record<ViewKind, [string, string]>> = {
      a: { F: ['1', '1'], T: ['2', '1'], S: ['3', '1'] },
      b: { F: ['1', '1'], S: ['2', '1'], T: ['1', '2'] },
      c: { F: ['1', '1'], T: ['1', '2'], S: ['1', '3'] },
      d: { F: ['1', '1'], S: ['1', '2'], T: ['2', '1 / 3'] },
    };
    const panels: Partial<Record<ViewKind, HTMLElement>> = {};
    for (const view of ['F', 'T', 'S'] as const) {
      const meta = VIEW_META[view];
      const data = state!.views[view];
      const [cols, rows] = viewDims(view);
      const panel = document.createElement('section');
      panel.className = 'view-panel';
      panel.dataset.view = view;
      panel.style.setProperty('--accent', accentOf(view).color);
      panel.style.setProperty('--accent-ink', accentOf(view).ink);
      panel.style.gridColumn = placement[layout][view][0];
      panel.style.gridRow = placement[layout][view][1];
      // The head's caption is nowrap, and max-content columns would let it
      // widen the panel past its own pixel grid (measured ~9px at 1024x768,
      // which hard-clipped the rightmost caption). Cap the head at the grid's
      // real width so the layout estimate stays truthful at every viewport and
      // a long caption ellipsizes instead of pushing the row out of the rail.
      panel.style.setProperty('--panel-w', `calc(23px + ${cols} * (var(--cell) + 3px))`);
      const head = document.createElement('div');
      head.className = 'view-head';
      const name = document.createElement('span');
      name.className = 'view-name';
      name.textContent = meta.name;
      const sub = document.createElement('span');
      sub.className = 'view-sub';
      // Axis and colour name are separate so a panel too narrow for both can
      // drop the tone (the tint and the legend already carry it) and keep the
      // axis, which is the part the player actually reads.
      const axis = document.createElement('span');
      axis.className = 'view-axis';
      axis.textContent = meta.axis;
      const tone = document.createElement('span');
      tone.className = 'view-tone';
      tone.textContent = meta.tone;
      sub.append(axis, tone);
      head.append(name, sub);
      const grid = document.createElement('div');
      grid.className = 'pixel-grid';
      grid.style.gridTemplateColumns = `15px repeat(${cols}, var(--cell))`;
      grid.style.gridTemplateRows = `13px repeat(${rows}, var(--cell))`;
      const editable = new Set(data.editable);
      const locked = new Set(data.locked);
      const fixedOn = new Set(data.fixedOn);

      const corner = document.createElement('span');
      corner.className = 'axis-corner';
      corner.style.gridColumn = '1';
      corner.style.gridRow = '1';
      grid.appendChild(corner);
      // Column labels along the top edge (x for F/T, z for S).
      for (let col = 0; col < cols; col += 1) {
        const label = document.createElement('span');
        label.className = 'axis-label';
        label.textContent = String(col);
        label.style.gridColumn = String(col + 2);
        label.style.gridRow = '1';
        grid.appendChild(label);
      }
      // Render top row first (largest b) for a natural reading order, with
      // row labels increasing upward so the grid matches world coordinates.
      for (let row = rows - 1; row >= 0; row -= 1) {
        const rowLabel = document.createElement('span');
        rowLabel.className = 'axis-label';
        rowLabel.textContent = String(row);
        rowLabel.style.gridColumn = '1';
        rowLabel.style.gridRow = String(rows - row + 1);
        grid.appendChild(rowLabel);
        for (let col = 0; col < cols; col += 1) {
          const key = `${col},${row}`;
          const pixel = document.createElement('button');
          pixel.className = 'pixel';
          pixel.dataset.view = view;
          pixel.dataset.a = String(col);
          pixel.dataset.b = String(row);
          const isEditable = editable.has(key);
          const isLocked = locked.has(key);
          const isFixed = fixedOn.has(key);
          pixel.dataset.editable = String(isEditable);
          pixel.dataset.locked = String(isLocked);
          pixel.dataset.fixedOn = String(isFixed);
          pixel.classList.toggle('editable', isEditable);
          pixel.classList.toggle('locked', isLocked && !isEditable && !isFixed);
          pixel.classList.toggle('fixed-on', isFixed && !isEditable);
          pixel.disabled = !isEditable;
          if (isEditable) {
            pixel.addEventListener('mouseenter', () => {
              send({ kind: 'hover', view, a: col, b: row });
              setReadout(hoverText(view, col, row));
            });
            pixel.addEventListener('mouseleave', () => {
              send({ kind: 'hoverEnd' });
              setReadout(READOUT_DEFAULT);
            });
            // Keyboard parity for the hover: walking the grid with the arrows
            // must light the same 3D column and readout the mouse does, or a
            // keyboard player edits the sheet blind.
            pixel.addEventListener('focus', () => {
              send({ kind: 'hover', view, a: col, b: row });
              setReadout(hoverText(view, col, row));
            });
            pixel.addEventListener('blur', () => {
              delete pixel.dataset.located;
              send({ kind: 'hoverEnd' });
              setReadout(READOUT_DEFAULT);
            });
            pixel.addEventListener('pointerdown', (event) => {
              if (event.button !== 0 || animating || pixel.disabled) return;
              if (event.pointerType !== 'mouse') {
                // A phone swipe can begin on an editable cell. It is a stroke
                // only if the same finger lifts on that cell without dragging.
                tap = event.isPrimary ? { id: event.pointerId, x: event.clientX, y: event.clientY, pixel } : undefined;
                return;
              }
              event.preventDefault();
              paintValue = !pixel.classList.contains('on');
              lastPaintKey = `${view}:${key}`;
              audio.cue('toggle');
              send({ kind: 'paint', view, a: col, b: row, on: paintValue });
            });
            pixel.addEventListener('pointerup', (event) => {
              if (!tap || event.pointerId !== tap.id || tap.pixel !== pixel) return;
              const hit = Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= 12
                && pixel.contains(document.elementFromPoint(event.clientX, event.clientY));
              tap = undefined;
              if (!hit || animating || pixel.disabled || menuOpen || detailOpen) return;
              audio.cue('toggle');
              send({ kind: 'toggle', view, a: col, b: row });
            });
            pixel.addEventListener('click', (event) => {
              // Only keyboard and assistive-technology activation is left.
              if (event.detail !== 0 || animating) return;
              audio.cue('toggle');
              send({ kind: 'toggle', view, a: col, b: row });
            });
          }
          pixel.style.gridColumn = String(col + 2);
          pixel.style.gridRow = String(rows - row + 1);
          grid.appendChild(pixel);
          pixelNodes.set(`${view}:${key}`, pixel);
        }
      }
      panel.append(head, grid);
      viewsHost.appendChild(panel);
      panels[view] = panel;
    }
    panelsCache = panels;
    applyMobileFocus();
    // A rebuild must not send keyboard focus back to <body>.
    if (focusKey) pixelNodes.get(focusKey)?.focus({ preventScroll: true });
  }

  const onPaintMove = (event: PointerEvent): void => {
    if (tap?.id === event.pointerId && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 12) tap = undefined;
    if (state?.complete || animating || paintValue === undefined || event.pointerType !== 'mouse') return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const pixel = target instanceof Element ? target.closest<HTMLButtonElement>('.pixel[data-editable="true"]') : null;
    if (!pixel || pixel.disabled) return;
    const view = pixel.dataset.view as ViewKind;
    const a = Number(pixel.dataset.a);
    const b = Number(pixel.dataset.b);
    const key = `${view}:${a},${b}`;
    if (key === lastPaintKey || !Number.isInteger(a) || !Number.isInteger(b)) return;
    lastPaintKey = key;
    send({ kind: 'paint', view, a, b, on: paintValue });
  };
  const endPaint = (): void => { tap = undefined; paintValue = undefined; lastPaintKey = ''; };
  const cancelMultitouch = (event: PointerEvent) => {
    if (tap && event.pointerId !== tap.id) tap = undefined;
  };
  window.addEventListener('pointerdown', cancelMultitouch, true);
  window.addEventListener('pointermove', onPaintMove);
  window.addEventListener('pointerup', endPaint);
  window.addEventListener('pointercancel', endPaint);
  window.addEventListener('blur', resetInteractionState);

  function applyMobileFocus(): void {
    const focused = singleSheet();
    shell.dataset.mobileFocus = String(focused);
    mobileViewsNode.setAttribute('aria-orientation', verticalTabs() ? 'vertical' : 'horizontal');
    sheetMode.hidden = !canZoomSheets();
    sheetMode.textContent = focused ? '三图对照' : '放大编辑';
    for (const [view, panel] of Object.entries(panelsCache)) {
      panel.hidden = focused && view !== mobileView;
    }
    for (const btn of mobileViewsNode.querySelectorAll<HTMLButtonElement>('button')) {
      const active = btn.dataset.view === mobileView;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      const panel = panelsCache[btn.dataset.view as ViewKind];
      if (panel) {
        panel.id = 'sheet-' + btn.dataset.view;
        btn.setAttribute('aria-controls', panel.id);
        if (focused) {
          panel.setAttribute('role', 'tabpanel');
          panel.setAttribute('aria-labelledby', btn.id);
        } else {
          panel.removeAttribute('role');
          panel.removeAttribute('aria-labelledby');
        }
      }
    }
  }

  /**
   * On a phone the 3D strip takes whatever height the focused sheet leaves.
   * The old fixed 42/58 split showed two rows of a 7x7 sheet and pushed the
   * rule card below the fold, because the editor's own scroll area was only
   * ~300px. Measuring the sheet's real bottom (independent of the current
   * scroll offset, and of the rule card's tier, which would otherwise make
   * this circular) keeps the whole drawing on screen and lets the strip grow
   * back on the levels whose sheets are small.
   */
  let lastWorldH = '';
  /** Whether the last live render saw a settled clear; `undefined` until then. */
  let lastSettled: boolean | undefined;
  /** The score and one optional action use about 70px at their most
   * compact. Longer closing lines use space left over by short sheets. */
  function mobilePlateRoom(base: number): number {
    if (!state?.complete || animating) return 0;
    const target = innerHeight >= 780 ? 182 : 150;
    return Math.max(0, Math.min(target, innerHeight - base - 180));
  }
  function fitMobileSplit(): void {
    if (!mobileFocus()) {
      if (!lastWorldH) return;
      lastWorldH = '';
      shell.style.removeProperty('--world-h');
      sendAspect();
      return;
    }
    if (worldExpanded) {
      // The drawings are set aside, so the strip takes everything the dock
      // does not need. The dock keeps its own row at the bottom of the rail.
      const need = dockNode.offsetHeight + 14;
      const world = Math.max(worldMin(viewDims(mobileView)[1]), window.innerHeight - need);
      const next = `${Math.round(world)}px`;
      if (next === lastWorldH) return;
      lastWorldH = next;
      shell.style.setProperty('--world-h', next);
      alignCanvas();
      sendAspect();
      return;
    }
    const top = scrollNode.getBoundingClientRect().top;
    const sheetBottom = viewsHost.getBoundingClientRect().bottom - top + scrollNode.scrollTop;
    const base = sheetBottom + 8 + dockNode.offsetHeight + 14 + (shell.dataset.coach === 'open' ? 44 : 0);
    const need = base + mobilePlateRoom(base);
    const world = Math.max(worldMin(viewDims(mobileView)[1]), window.innerHeight - need);
    const next = `${Math.round(world)}px`;
    if (next === lastWorldH) return;
    lastWorldH = next;
    shell.style.setProperty('--world-h', next);
    // The strip's height is part of what the camera frames, and no window
    // resize happened: re-centre the canvas on the new strip and report the
    // new visible share, or the level stays framed for the old, taller strip
    // and the editor crops its near half.
    alignCanvas();
    sendAspect();
  }

  sheetMode.addEventListener('click', () => {
    if (!canZoomSheets()) return;
    focusOverride = !singleSheet();
    renderViews();
    renderCoach();
  });
  const sheetTabs = [...mobileViewsNode.querySelectorAll<HTMLButtonElement>('button')];
  for (const [index, btn] of sheetTabs.entries()) {
    btn.id = 'tab-' + btn.dataset.view;
    btn.addEventListener('keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      const n = sheetTabs.length;
      const next = event.key === 'ArrowRight' || (verticalTabs() && event.key === 'ArrowDown');
      const previous = event.key === 'ArrowLeft' || (verticalTabs() && event.key === 'ArrowUp');
      const to = next ? (index + 1) % n : previous ? (index + n - 1) % n
        : event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : -1;
      if (to < 0) return;
      event.preventDefault();
      sheetTabs[to].focus({ preventScroll: true });
      sheetTabs[to].click();
    });
    btn.addEventListener('click', () => {
      const view = btn.dataset.view as ViewKind | undefined;
      if (!view || view === mobileView) return;
      visited = -1;
      mobileView = view;
      renderViews();
      renderCoach();
    });
  }

  /** How many pixel columns the chosen layout puts side by side. */
  function layoutColumns(layout: 'a' | 'b' | 'c' | 'd'): number {
    if (singleSheet()) return viewDims(mobileView)[0];
    const [cf] = viewDims('F');
    const [ct] = viewDims('T');
    const [cs] = viewDims('S');
    if (layout === 'a') return cf + ct + cs;
    if (layout === 'b') return Math.max(cf, ct) + cs;
    if (layout === 'd') return Math.max(cf, cs) + ct;
    return Math.max(cf, ct, cs);
  }

  function renderViews(): void {
    if (!state) return;
    // Measure BEFORE clearing: an overflow scrollbar disappearing would change
    // clientWidth by a pixel or two and make --cell oscillate between renders.
    // A long generated title must not move the sheet and buttons down
    // an extra row on short landscapes or larger text sizes.
    if (!isCampaignLevelId(state.levelId)) {
      const name = levelLabel(state.levelId, preludeNode.clientWidth < 348);
      if (titleNode.textContent !== name) titleNode.textContent = name;
    }
    // The breakpoint changes both header and dock measurements.
    applyMobileFocus();
    const { layout, cell } = chooseLayout();
    if (toolsNode.matches(':popover-open')) positionTools();
    fitNote();
    // Keep practice available on phones, whose compact header has no objective row.
    const practiceHome = compactEditor() ? toolsNode : goalNode.parentElement!;
    if (practiceNextNode.parentElement !== practiceHome) practiceHome.append(practiceNextNode);
    const key = structureSignature(layout, cell);
    viewsHost.dataset.structureKey = key;
    // Restore the measured size even if the previous layout needed the
    // horizontal overflow adjustment below.
    shell.style.setProperty('--cell', `${cell}px`);
    if (key !== structureKey) {
      buildStructure(layout, cell);
      structureKey = key;
    }
    viewsHost.classList.toggle('tutorial', !singleSheet() && state.levelId === '01' && layout === 'c');
    // A reused structure can still be crossing the single-sheet breakpoint.
    // Restore all visible panels before measuring their combined width.
    applyMobileFocus();
    // Safety net: the estimate above only knows the pixel grid. If anything
    // still pushes the row past the rail, hand the stolen pixels back to the
    // cells. Two passes at most and only ever downwards, so a pathological
    // case can neither spin the layout nor leave a clipped drawing behind.
    let fitted = cell;
    for (let pass = 0; pass < 2; pass += 1) {
      const over = viewsHost.scrollWidth - viewsHost.clientWidth;
      const excess = singleSheet() || state.complete ? 0
        : viewsHost.offsetHeight + preludeNode.offsetHeight + 12 - scrollNode.clientHeight;
      if (over <= 0 && excess <= 0) break;
      const rows = (['F', 'T', 'S'] as const).map(v => viewDims(v)[1]);
      const heightUnits = layout === 'c' ? rows.reduce((sum, n) => sum + n, 0) : Math.max(...rows);
      const shrink = Math.ceil(Math.max(over / layoutColumns(layout), excess / heightUnits));
      const next = Math.max(mobileFocus() ? phoneCellMin() : CELL_MIN, fitted - shrink - 1);
      if (next >= fitted) break;
      fitted = next;
      shell.style.setProperty('--cell', `${fitted}px`);
    }
    // A panel too narrow for its caption keeps the axis and drops the colour
    // name. Measured on the final cell: the tone is compared against its own
    // box (a flex item that cannot fit collapses to zero width, which the
    // parent's overflow check cannot see), and the verdict is cached per panel
    // width so a hidden tone is never re-measured and flipped back.
    for (const panel of viewsHost.querySelectorAll<HTMLElement>('.view-panel')) {
      const tone = panel.querySelector<HTMLElement>('.view-tone');
      if (!tone) continue;
      const width = `${Math.round(panel.getBoundingClientRect().width)}`;
      if (panel.dataset.tightKey === width) continue;
      panel.dataset.tight = 'false';
      panel.dataset.tight = tone.scrollWidth <= tone.clientWidth + 1 ? 'false' : 'true';
      panel.dataset.tightKey = width;
    }
    updatePixelStates();
    if (pickedVoxel) applyPick(pickedVoxel, pickPinned);
    setReadout(READOUT_DEFAULT);
    fitMobileSplit();
    syncLocate();
    fitNote();
  }

  let levelRenderKey = '';
  let liveRenderKey = '';

  /** The player needs the constraints before spending the first rewrite. */
  function renderLevelRules(): void {
    if (!state) return;
    syncLevelIndex(state);
    const campaign = isCampaignLevelId(state.levelId);
    titleNode.textContent = campaign
      ? `${state.levelId} · ${state.levelTitle}`
      : levelLabel(state.levelId);
    titleNode.title = isPracticeLevelId(state.levelId) ? `题号 ${state.levelId}` : '';
    themeNode.textContent = isPracticeLevelId(state.levelId) ? '' : state.levelTheme;
    levelPagerNode.hidden = !campaign;
    const levelIndex = state.levelTabs.findIndex((tab) => tab.id === state?.levelId);
    levelPrevNode.disabled = levelIndex <= 0;
    levelNextNode.disabled = levelIndex < 0 || levelIndex >= state.levelTabs.length - 1;
    worldArea.dataset.cameraDistance = String(state.cameraDistance);
    worldArea.dataset.cameraAspect = String(state.cameraAspect);
    // Rules come from LevelData.mechanics and grow with difficulty: L01 has
    // the invariant alone, later levels add tags. Nothing is hidden because a
    // big drawing happened to eat the rail, and no rule is guessed from a
    // numeric threshold.
    const { facts, points } = ruleFacts(state);
    const board = boardWidth() > 5 ? 'wide' : 'small';
    if (shell.dataset.board !== board) {
      shell.dataset.board = board;
      alignCanvas();
      sendAspect();
    }
    goalNode.textContent = `让 ${state.residents.length} 位居民抵达终点`;
    detailGoalNode.textContent = goalNode.textContent;
    detailBadgeNode.textContent = levelLabel(state.levelId);
    detailFactsNode.textContent = facts;
    const pointItems = (text: string) => {
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    };
    detailPointsNode.replaceChildren(...points.map(pointItems));
    // The complete phase table belongs in the rules sheet.
    phaseDetailNode.hidden = state.phases.length < 3;
    const phaseRows = state.phases.map((p) => {
      const row = document.createElement('div');
      row.className = 'phase-row';
      const code = document.createElement('code');
      code.textContent = `F(${p.f},${p.y}) ∧ S(${p.s},${p.y})`;
      const at = document.createElement('b');
      at.textContent = p.at;
      row.append(code, at);
      return row;
    });
    phaseDetailRowsNode.replaceChildren(...phaseRows);
    toggleNode.title = detailBadgeNode.textContent + ' · 查看规则和演示';
    toggleNode.dataset.level = state.levelId;
    if (state.levelId !== shownLevel) { shownLevel = state.levelId; setDetail(false); }
  }

  /** Keep earlier arrivals lit while the next residents are still walking. */
  const settledArrivals = new Set<string>();
  function renderLiveState(): void {
    if (!state) return;
    if (!animating) {
      settledArrivals.clear();
      for (const r of state.residents) if (r.arrived) settledArrivals.add(r.id);
    }
    // Constraint violations are shown BEFORE the player commits.
    const blocked = state.conflictReasons.length > 0;
    // After a legal rewrite that still leaves someone short, explain exactly
    // which bridge is missing instead of the uninformative "世界已重构".
    const stuck = !blocked && !state.hasChanges && !hint?.cells.length && !state.complete && state.writes > 0 && state.stuck.length > 0;
    // The drawing note already explains any blocked rewrite.
    const levelAnnouncement = state.message === (isCampaignLevelId(state.levelId)
      ? `第 ${state.levelId} 关 · ${state.levelTitle}`
      : state.levelTitle);
    showToast(state.complete || stuck || blocked ? '' : state.message, state.messageSeq, levelAnnouncement);
    writesNode.textContent = String(state.writes);
    bestNode.textContent = `/ 最优 ${state.minWrites}`;
    el<HTMLElement>('#world-mobile-status').textContent =
      `改写 ${state.writes} 次 · 最优 ${state.minWrites} · 抵达 ${settledArrivals.size}/${state.residents.length}`;
    writesNode.classList.toggle('over-par', state.writes > state.minWrites);
    // Keep the raw joined line in #stuck: the playthrough reads its textContent
    // as the R07 assertion and screen readers announce it via the feedback card.
    // Players see the structured card instead — one resident per row, with the
    // "who / where" headline separated from the "what's missing / what to do"
    // detail. The old rendering was a 320px-width 11px run-on sentence that
    // clipped at the ellipsis in the screenshot.
    stuckNode.textContent = stuck ? `⋯ ${state.stuck.join('；')}` : '';
    renderStuckCard(stuck ? state.stuck : []);

    const unchanged = blocked && !state.conflicts.length && state.hasChanges
      && !state.previewAdded.length && !state.previewRemoved.length;
    const invalid = conflictTargets(state);
    const companions = unchanged ? companionViews(state) : [];
    const hintLine = hintSentence();
    const pending = remainingHintCells();
    const pendingSheets = [...new Set(pending.map(c => c.view))];
    // An incomplete intersection is normal while drawing. Only a real
    // collision earns red ink. Keep the engine's detail in the full note.
    conflictNode.textContent = state.conflicts.length ? conflictHeadline(state)
      : unchanged ? '方块还没有变化' : blocked ? state.conflictReasons.join('、') : '';
    conflictNode.title = state.conflictReasons.join('、');
    conflictNode.classList.toggle('active', blocked && !unchanged);
    const names = (views: ViewKind[]) => views.map(v => VIEW_META[v].name).join('、');
    const parts: string[] = [];
    if (state.conflicts.length) {
      const affected = [...new Set(invalid.map(t => t.view))];
      if (affected.length) parts.push('检查' + names(affected) + '的红框格');
    } else if (unchanged) {
      parts.push(companions.length ? '对照' + names(companions) + '，让三图相交' : '试试调整其他格子，让三图相交');
    } else {
      if (state.previewAdded.length) parts.push(`新增 ${state.previewAdded.length} 个方块`);
      if (state.previewRemoved.length) parts.push(`移除 ${state.previewRemoved.length} 个方块`);
      if (state.hasChanges && state.ineffective.length) {
        const labels = state.ineffective.map(k => k[0] + '(' + k.slice(2) + ')').join('、');
        parts.push(labels + ' 还未与另外两张图相交');
      }
    }
    hintNode.textContent = hintLine || parts.join(' · ');
    const previous = inspection[visited];
    if (previous?.cell) pixelNodes.get(previous.view + ':' + previous.cell)?.removeAttribute('data-located');
    visited = -1;
    inspection = state.complete || animating ? []
      : hintTier >= 2 && pending.length ? pending.map(c => ({ view: c.view, cell: `${c.a},${c.b}` }))
      : invalid.length ? invalid
      : stuck ? routeTargets(state, state.routeGaps)
      : (pendingSheets.length ? pendingSheets : companions).map(view => ({ view }));
    syncLocate();
    feedbackNode.toggleAttribute('data-incomplete', unchanged);
    // A conflict warning always wins. Otherwise the animation card already
    // narrates the rewrite, so a second "世界已重构" status card is noise.
    feedbackNode.hidden = blocked ? false
      : state.complete || animating || (parts.length === 0 && !stuck && !hintLine);
    // Always start a new diagnosis at its first line.
    feedbackNode.scrollTop = 0;
    feedbackNode.dataset.conflict = blocked ? 'true' : 'false';
    feedbackNode.dataset.stuck = stuck ? 'true' : 'false';
    // Only genuine blockers are announced. The visible card's text is written
    // before it unhides, which most screen readers never replay; this region
    // stays mounted and changes exactly when a player needs to hear a reason.
    const announcement = blocked
      ? `冲突：${state.conflictReasons.join('；')}`
      : stuck ? `下一站：${state.stuck.join('；')}` : '';
    if (a11yDiagnosisNode.textContent !== announcement) a11yDiagnosisNode.textContent = announcement;

    // Hold the closing beat until the walking animation settles. Showing the
    // ending card / "next level" / filled dots while the resident is still at
    // its starting cell contradicts what the player sees in the 3D scene.
    const settledComplete = state.complete && !animating;
    commitNode.hidden = settledComplete;
    hintBtn.hidden = settledComplete;
    nextNode.hidden = !settledComplete;
    nextNode.classList.toggle('primary', settledComplete);
    practiceNextNode.hidden = isCampaignLevelId(state.levelId) || settledComplete;
    commitNode.disabled = !state.hasChanges || blocked || state.complete || animating;
    draftToolsNode.hidden = !state.hasChanges || state.complete;
    draftCountNode.textContent = `草稿 ${state.draftEditCount} 格`;
    undoNode.disabled = animating || (!state.canUndoDraft && !state.hasChanges && !state.canUndo);
    undoNode.title = state.canUndoDraft
      ? (state.hasChanges ? '撤销最后一笔草稿' : '恢复上一版草稿')
      : state.hasChanges ? '还原当前草稿' : '撤销上一次世界改写';
    if (undoNode.disabled) undoNode.title = animating ? '改写完成后可撤销' : '还没有可撤销的操作';
    undoNode.setAttribute('aria-label', undoNode.disabled ? '撤销' : undoNode.title);
    draftClearNode.hidden = !state.hasChanges;
    draftClearNode.disabled = animating;
    // A disabled primary button says nothing about WHY it is disabled. The
    // visible name stays "改写世界" (it is what the guide and the shortcuts call
    // it); the title becomes its accessible description, so assistive tech and
    // tooltip users get the gate instead of a dead control.
    commitNode.setAttribute('aria-busy', String(animating));
    commitLabel.textContent = animating ? '改写中' : '改写世界';
    commitNode.title = animating ? '等待居民走完' : blocked ? state.conflictReasons.join('；')
      : state.hasChanges ? '改写世界（Enter）' : '先改动图纸，再改写世界';
    if (blocked) commitNode.setAttribute('aria-describedby', 'conflict');
    else commitNode.removeAttribute('aria-describedby');
    commitNode.classList.toggle('primary', !state.complete);
    commitNode.classList.toggle('blocked', blocked && !unchanged);
    // A hint is only meaningful while there is still something to solve, and
    // asking mid-animation would answer for a world that is about to change.
    // A request in flight is not a second press: the answer is one message.
    hintBtn.disabled = settledComplete || animating || hintPending;
    hintBtn.setAttribute('aria-busy', String(hintPending));
    hintBtn.dataset.tier = String(hintTier);
    hintLabel.textContent = hintTier === 0 ? '提示' : `提示 ${hintTier}/3`;
    hintBtn.title = hintTier === 0
      ? '先给思路，再给位置，最后才给答案'
      : hintTier < 3 ? `再按一次：${hintTier === 1 ? '圈出要动的格子' : '给出确切答案'}` : '答案已经给出';
    const forward = forwardAction(state);
    nextLabel.textContent = forward.label;
    nextNode.title = forward.description;
    practiceNextNode.title = forward.description;
    practiceNextNode.disabled = animating;
    const done = settledArrivals.size;
    progressNode.replaceChildren();
    // The draft's reach answer: a dot that would move on this rewrite is ringed
    // BEFORE the write is spent, so "this rewrite helps nobody" is visible
    // while it can still be changed.
    const reachById = new Map(state.reach.map((r) => [r.id, r]));
    let moving = 0;
    for (const r of state.residents) {
      const arrived = settledArrivals.has(r.id);
      const steps = reachById.get(r.id)?.steps ?? 0;
      const willWalk = !arrived && !animating && state.hasChanges && steps > 0;
      if (willWalk) moving += 1;
      const dot = document.createElement('span');
      dot.className = `resident-dot${arrived ? ' arrived' : ''}${willWalk ? ' will-walk' : ''}`;
      dot.style.setProperty('--dot', r.color);
      dot.textContent = r.id.toUpperCase();
      dot.title = arrived
        ? `居民 ${r.id.toUpperCase()} · 已抵达`
        : willWalk
          ? `居民 ${r.id.toUpperCase()} · 改写后前进 ${steps} 格`
          : `居民 ${r.id.toUpperCase()} · ${animating ? '行进中' : '等待改写'}`;
      progressNode.appendChild(dot);
    }
    const count = document.createElement('strong');
    count.textContent = `${done} / ${state.residents.length}`;
    count.classList.toggle('pending', animating);
    progressNode.appendChild(count);
    if (moving > 0) {
      const note = document.createElement('em');
      note.className = 'reach-note';
      note.textContent = `改写后 ${moving} 人前进`;
      progressNode.appendChild(note);
    }
    endingNode.textContent = settledComplete ? state.endingLine : '';
    endingNode.classList.toggle('show', settledComplete);
    // Replace the teaching plate with a closing plate only once the walking
    // animation has settled, so the rail never celebrates an unfinished walk.
    const levelId = state.levelId;
    const pageName = isCampaignLevelId(levelId)
      ? `${state.levelId} · ${state.levelTitle}`
      : levelLabel(levelId);
    let nextText = forward.description;
    const today = todayKey();
    const trio = practiceTrio(save, today);
    if (isDailyLevelId(levelId)) {
      // The daily's plate is where the week is closed out: the streak, whether
      // a mend was spent, and how many days of this week are still open.
      const dateKey = dateKeyFromLevelId(levelId);
      const week = weekProgress(save, dateKey);
      const parts = dateKey === today ? [] : [`${pageName} 已完成`];
      if (dateKey === today) {
        if (mendedToday(save, dateKey)) parts.push('补签卡补上了昨天');
        parts.push(`连续 ${visibleStreak(save, dateKey)} 天`);
        parts.push(week.full ? '本周七题全部完成' : week.goalMet ? '周目标已达成' : `周目标 ${week.covered}/${week.goal}`);
      }
      nextText = parts.join(' · ');
    } else if (isPracticeLevelId(levelId)) {
      // A practice page has no successor in the tab row, so the plate names the
      // reason to come back: what is left of today's three pages.
      const tail = trio.complete ? '今日三题已完成' : `今日三题还差 ${trio.goal - trio.count} 题`;
      nextText = `已解 ${save.practice.solved} 题 · 最优 ${save.practice.optimal} 题 · ${tail}`;
    }
    const par = state.writes <= state.minWrites;
    const hintNote = hintsUsed === 0 ? '未用提示' : `用了 ${hintsUsed} 次提示`;
    const parText = par ? '最优解' : `比最优多 ${state.writes - state.minWrites} 次`;
    clearNextNode.textContent = nextText;
    // The moment after a clear is the only time a player is looking for "what
    // next", so ONE secondary action lives here and it is the most valuable
    // one available: today's page while it is still waiting, otherwise the next
    // of today's three practice pages, otherwise a second attempt while there
    // is still a mark to earn. Nothing is offered when there is nothing to gain.
    const dailyPending = !dailyCleared(save, today);
    const gain = state.writes - state.minWrites;
    const nextTrioTier = trio.next ? parseGeneratedLevelId(trio.next) : undefined;
    if (isPracticeLevelId(levelId) && trio.next) {
      const difficulty = nextTrioTier?.kind === 'practice' ? TIERS[nextTrioTier.tier].label : '';
      clearHookNode.dataset.kind = 'trio';
      clearHookNode.textContent = '下一题';
      clearHookNode.title = `今日三题 · 下一题 ${difficulty}`;
    } else if (!isDailyLevelId(levelId) && dailyPending) {
      clearHookNode.dataset.kind = 'daily';
      clearHookNode.textContent = '今日一题';
      clearHookNode.title = '打开今天的每日一题';
    } else if (!isDailyLevelId(levelId) && (gain > 0 || hintsUsed > 0)) {
      clearHookNode.dataset.kind = 'retry';
      clearHookNode.textContent = '重画本关';
      clearHookNode.title = gain > 0 ? `争取少改写 ${gain} 次` : '尝试不用提示再通关一次';
    } else {
      delete clearHookNode.dataset.kind;
      clearHookNode.textContent = '';
    }
    clearHookNode.hidden = !clearHookNode.dataset.kind;
    // The daily's reward moment is also when a player wants to tell someone, so
    // the plate carries the result as text. It never carries the drawing: a
    // shared card must not spoil the page.
    const shareDaily = isDailyLevelId(levelId);
    clearShareNode.hidden = !shareDaily;
    if (shareDaily) {
      const text = dailyShareText(dateKeyFromLevelId(levelId), state.writes, state.minWrites, hintsUsed === 0);
      if (clearShareNode.dataset.text !== text) {
        clearShareNode.dataset.text = text;
        clearShareNode.textContent = '复制成绩';
      }
    }
    clearMiniNode.textContent = `改写 ${state.writes} 次 · ${hintNote}`;
    clearParNode.textContent = parText;
    clearParNode.dataset.par = par ? 'best' : 'over';
    noteNode.dataset.mode = settledComplete ? 'result' : 'rule';
    // A phone only shows the closing plate if the split hands it room, and the
    // split is measured from the sheet: re-run it when a level becomes solved,
    // and again when the next level takes that room back. `undefined` means the
    // first state after a load, so a reload onto a cleared page splits too.
    if (settledComplete !== lastSettled) {
      lastSettled = settledComplete;
      fitMobileSplit();
    }

    renderGuide();
    fitNote();
    renderCoach();
  }

  function render(): void {
    if (!state) return;
    if (state.levelId !== levelRenderKey) {
      levelRenderKey = state.levelId;
      renderLevelRules();
    }
    syncDailyChip();
    const liveKey = JSON.stringify([
      state.levelId, state.writes, state.complete, state.hasChanges, state.canUndo, state.canUndoDraft,
      state.conflictReasons, state.stuck, state.routeGaps, state.previewAdded, state.previewRemoved,
      state.ineffective, state.ineffectiveLocked, state.residents, state.views,
      state.voxels.length, state.message, state.messageSeq, animating,
    ]);
    if (liveKey === liveRenderKey) return;
    liveRenderKey = liveKey;
    renderLiveState();
    renderViews();
    renderCoach();
  }

  el<HTMLButtonElement>('#commit').addEventListener('click', () => { audio.cue('commit'); send({ kind: 'commit' }); });
  worldExpandNode.addEventListener('click', () => {
    audio.cue('menu');
    worldExpanded = !worldExpanded;
    shell.dataset.world = worldExpanded ? 'expanded' : 'split';
    worldExpandNode.setAttribute('aria-pressed', String(worldExpanded));
    worldExpandNode.textContent = worldExpanded ? '收起 3D' : '展开 3D';
    // The strip's box changed without a window resize: re-split, re-centre the
    // canvas on the new strip and report the new visible share, or the level
    // stays framed for the strip that is no longer there.
    fitMobileSplit();
    renderCoach();
    alignCanvas();
    sendAspect();
  });
  el<HTMLButtonElement>('#coach-skip').addEventListener('click', () => {
    audio.cue('menu');
    save = { ...save, coach: true };
    persist();
    renderCoach();
  });
  undoNode.addEventListener('click', () => {
    if (!state || animating) return;
    audio.cue('undo');
    send({ kind: 'undo' });
  });
  // Navigation only. Jump to a sheet, a conflict or a coordinate already
  // visible in a diagnosis or hint. This action never paints a cell.
  let inspection: DrawingTarget[] = [];
  let visited = -1;
  function inspectionIndex(): number {
    if (!inspection.length || (mobileFocus() && worldExpanded)) return -1;
    if (visited >= 0 && inspection[visited]) return (visited + 1) % inspection.length;
    if (singleSheet()) {
      const other = inspection.findIndex(t => t.view !== mobileView);
      if (other >= 0) return other;
    }
    return inspection[0].cell ? 0 : -1;
  }

  function syncLocate(): void {
    const target = inspection[inspectionIndex()];
    locateNode.hidden = !target;
    if (!target) return;
    const sheet = VIEW_META[target.view].name;
    const label = target.cell ? (visited >= 0 && inspection.length > 1 ? '下一格' : '定位') : '查看';
    locateNode.textContent = target.cell ? label : '看' + sheet;
    locateNode.setAttribute('aria-label', target.cell
      ? `${label}，${sheet} ${target.view}(${target.cell})` : '查看' + sheet);
    locateNode.title = target.cell ? `查看${sheet} ${target.view}(${target.cell})` : '查看' + sheet;
  }

  locateNode.addEventListener('click', () => {
    const index = inspectionIndex();
    const target = inspection[index];
    if (!target || !state || state.complete || animating || paused) return;
    audio.cue('menu');
    visited = index;
    if (singleSheet() && mobileView !== target.view) {
      mobileView = target.view;
      renderViews();
      renderCoach();
    }
    const node = target.cell ? pixelNodes.get(target.view + ':' + target.cell)
      : sheetTabs.find(btn => btn.dataset.view === target.view);
    if (!node || node.disabled || !node.getClientRects().length) return;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (target.cell) node.dataset.located = 'true';
    syncLocate();
    fitNote();
  });

  // Keep a stable space for two lines. On compact screens offer the
  // full diagnosis on demand instead of relying on a hidden scrollbar.
  function fitNote(): void {
    const active = feedbackNode.hidden ? guideNode : feedbackNode;
    const focused = document.activeElement === readNoteNode;
    readNoteNode.hidden = true;
    if (!active.hidden && active.clientHeight && active.scrollHeight > active.clientHeight + 1) {
      readNoteNode.hidden = false;
      if (focused) readNoteNode.focus({ preventScroll: true });
      const rect = dockNode.getBoundingClientRect();
      fullNoteNode.style.right = Math.max(8, innerWidth - rect.right) + 'px';
      fullNoteNode.style.bottom = Math.max(8, innerHeight - rect.top) + 'px';
      fullNoteNode.style.width = Math.min(460, rect.width) + 'px';
      fullNoteNode.style.maxHeight = Math.max(80, rect.top - 10) + 'px';
      fullNoteNode.textContent = active === guideNode ? guideNode.textContent
        : [conflictNode.title, hintNode.textContent, ...(stuckNode.textContent ? state?.stuck ?? [] : [])].filter(Boolean).join('\n');
    } else if (fullNoteNode.matches(':popover-open')) fullNoteNode.hidePopover();
  }
  // Native popovers provide light dismiss and Escape.
  function positionTools(): void {
    const rect = moreNode.getBoundingClientRect();
    toolsNode.style.right = Math.max(8, innerWidth - rect.right) + 'px';
    toolsNode.style.bottom = Math.max(8, innerHeight - rect.top + 8) + 'px';
  }
  toolsNode.addEventListener('beforetoggle', event => {
    const open = (event as ToggleEvent).newState === 'open';
    moreNode.setAttribute('aria-expanded', String(open));
    if (open) positionTools();
  });
  const tools = () => [...toolsNode.querySelectorAll<HTMLButtonElement>('button:not([hidden]):enabled')];
  moreNode.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    if (!toolsNode.matches(':popover-open')) toolsNode.showPopover();
    tools().at(event.key === 'ArrowDown' ? 0 : -1)?.focus();
  });
  toolsNode.addEventListener('keydown', event => {
    const items = tools();
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const n = items.length;
    if (event.key === 'Escape') {
      event.preventDefault();
      toolsNode.hidePopover();
      moreNode.focus({ preventScroll: true });
      return;
    }
    const to = event.key === 'ArrowDown' ? (i + 1) % n : event.key === 'ArrowUp' ? (i + n - 1) % n
      : event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    event.preventDefault();
    items[to]?.focus();
  });
  // Leave the popover on Tab without stealing focus from the next item.
  const leaveTools = (event: FocusEvent) => {
    if (event.relatedTarget instanceof Node && !toolsNode.contains(event.relatedTarget)
      && event.relatedTarget !== moreNode && toolsNode.matches(':popover-open')) toolsNode.hidePopover();
  };
  moreNode.addEventListener('focusout', leaveTools);
  toolsNode.addEventListener('focusout', leaveTools);
  toolsNode.addEventListener('click', event => {
    if (!(event.target instanceof Element) || !event.target.closest('button')) return;
    toolsNode.hidePopover();
    moreNode.focus({ preventScroll: true });
  });
  draftClearNode.addEventListener('click', () => { audio.cue('reset'); send({ kind: 'draftClear' }); });
  el<HTMLButtonElement>('#reset').addEventListener('click', pressReset);
  const resetCamera = () => { audio.cue('menu'); send({ kind: 'camera', action: 'reset' }); };
  el<HTMLButtonElement>('#cam-reset').addEventListener('click', resetCamera);
  compassNode.addEventListener('click', resetCamera);
  hintBtn.addEventListener('click', pressHint);
  // The footer and its button always describe the same destination, even
  // when the last chapter was reached through free selection.
  function forwardAction(s: Snapshot) {
    const spec = parseGeneratedLevelId(s.levelId);
    if (spec) {
      const tier = spec.kind === 'practice' ? spec.tier : dailyTier(spec.dateKey);
      return {
        label: spec.kind === 'daily' ? '练习一题' : '再来一题',
        description: `随机生成一道${TIERS[tier].label}难度的练习`,
        run: () => openPage(practiceLevelId(nextPracticeSeed(), tier)),
      };
    }
    const index = s.levelTabs.findIndex((tab) => tab.id === s.levelId);
    const next = s.levelTabs[index + 1];
    if (next) return {
      label: '下一关', description: `下一关 · ${next.label}`,
      run: () => openPage(next.id),
    };
    const missing = s.levelTabs.find((tab) => !save.cleared.includes(tab.id));
    if (missing) return {
      label: `去第${missing.id}关`, description: `尚未通关 · ${missing.label}`,
      run: () => openPage(missing.id),
    };
    return {
      label: '看结局', description: `${s.levelTabs.length} 关已完成 · 未绘，仍在继续`,
      run: () => { audio.cue('menu'); setEnding(true); },
    };
  }
  for (const button of [nextNode, practiceNextNode]) {
    button.addEventListener('click', () => {
      if (state && !animating) forwardAction(state).run();
    });
  }
  // On short screens the disclosure can start against the lower edge.
  // Reveal the content, keeping the summary below the sticky close button.
  for (const section of detailNode.querySelectorAll('details')) {
    section.addEventListener('toggle', () => {
      if (!detailOpen || !section.open) return;
      const head = detailNode.querySelector('.rule-detail-head')!.getBoundingClientRect();
      const box = section.getBoundingClientRect();
      const over = box.bottom - detailNode.getBoundingClientRect().bottom;
      if (over > 0) detailNode.scrollTop += Math.max(0, Math.min(over + 8, box.top - head.bottom - 6));
    });
  }
  toggleNode.addEventListener('click', () => setDetail(!detailOpen));
  el<HTMLButtonElement>('#rule-detail-close').addEventListener('click', () => setDetail(false));

  /** B4: opening menu, level select, settings, and the ending curtain. */
  const freshStart = (): void => {
    audio.cue('menu');
    leaveChallengeLink();
    persistencePaused = false;
    // The streak and the practice tally are meta-progress, not campaign
    // progress: "从头再画" must never cost the player their daily run.
    save = {
      ...emptySave(),
      muted: save.muted,
      largeText: save.largeText,
      // The palette and the "guide already seen" flag are settings, not
      // campaign progress: restarting must never switch a player's
      // accessibility palette back, or re-run a guide they dismissed.
      cvd: save.cvd,
      coach: save.coach,
      started: true,
      daily: save.daily,
      practice: save.practice,
      ...outsideCampaign(save),
    };
    persist();
    setEnding(false);
    setMenu(false);
    // Opening the book: the first page turns even when the world behind the
    // menu is already L01, so the player sees the cover lift.
    resetAttempt();
    playTransition('01');
    send({ kind: 'level', id: '01' });
  };
  for (const button of [menuStartNode, menuRestartNode, endingReplayNode]) {
    button.addEventListener('click', () => {
      if (campaignRestartNeedsConfirmation()) {
        confirmProgressChange(button, '重开旅程', '旅程成绩和旅程草稿将清除。每日题、练习进度和设置会保留。', freshStart);
      } else freshStart();
    });
  }
  menuContinueNode.addEventListener('click', () => {
    audio.cue('menu');
    persistencePaused = false;
    save = { ...save, started: true };
    persist();
    const id = openingMenu ? continueLevel(save, levelIds()) : save.levelId;
    const restore = openingMenu;
    const resume = restore ? attemptFor(save, id) : undefined;
    setMenu(false);
    if (restore || id !== state?.levelId) {
      turnTo(id);
      send({ kind: 'level', id, resume });
    }
  });
  for (const [button, delta] of [[levelPrevNode, -1], [levelNextNode, 1]] as const) {
    button.addEventListener('click', () => {
      if (!state) return;
      const index = state.levelTabs.findIndex((tab) => tab.id === state?.levelId);
      const target = state.levelTabs[index + delta];
      if (!target) return;
      openPage(target.id);
    });
  }
  menuLevelsNode.addEventListener('click', () => {
    audio.cue('menu');
    setMenu(false);
  });
  menuMasteryNode.addEventListener('click', () => {
    const ids = levelIds();
    const target = ids.find((id) => save.cleared.includes(id) && !save.flawless.includes(id))
      ?? ids.find((id) => !save.cleared.includes(id));
    if (!target) return;
    openPage(target);
  });
  menuRandomNode.addEventListener('click', () => {
    const ids = levelIds();
    if (!ids.length) return;
    const choices = ids.filter(id => id !== state?.levelId);
    const target = choices[Math.floor(Math.random() * choices.length)] ?? ids[0];
    openPage(target);
  });
  menuEndingNode.addEventListener('click', () => { audio.cue('menu'); setEnding(true); });
  // The daily and practice pages live in the menu, so a level must be able to
  // go back to it without a reload.
  menuOpenNode.addEventListener('click', () => {
    audio.cue('menu');
    menuOpenNode.focus({ preventScroll: true });
    setMenu(true);
  });
  for (const page of ['campaign', 'daily', 'settings'] as const) {
    const { entry, heading } = menuPages[page];
    entry.addEventListener('click', () => {
      audio.cue('menu');
      showMenuPage(page);
      heading.focus({ preventScroll: true });
    });
  }
  menuBackNode.addEventListener('click', () => {
    audio.cue('menu');
    backToMenuHome();
  });
  levelSelectNode.addEventListener('click', () => {
    audio.cue('menu');
    levelSelectNode.focus({ preventScroll: true });
    const current = Array.from(menuLevelListNode.querySelectorAll<HTMLButtonElement>('.menu-level'));
    const first = current.find((button) => button.dataset.level === state?.levelId);
    setMenu(true, 'campaign', first);
  });
  menuDailyNode.addEventListener('click', () => openMenuDaily(todayKey()));
  // The closing plate's one secondary action: today's page, or a second
  // attempt at the page just cleared while a mark is still on the table.
  clearHookNode.addEventListener('click', () => {
    if (clearHookNode.dataset.kind === 'retry' && state) {
      audio.cue('menu');
      turnTo(state.levelId);
      send({ kind: 'level', id: state.levelId });
      return;
    }
    if (clearHookNode.dataset.kind === 'daily') {
      openPage(`d${todayKey().replace(/-/g, '')}`);
      return;
    }
    if (clearHookNode.dataset.kind === 'trio') {
      const next = practiceTrio(save, todayKey()).next;
      if (next) openPage(next);
    }
  });
  clearShareNode.addEventListener('click', () => {
    const text = clearShareNode.dataset.text ?? '';
    if (!text) return;
    audio.cue('menu');
    void copyText(text).then((copied) => {
      clearShareNode.textContent = copied ? '已复制 ✓' : '复制失败';
      showToast(copied ? '成绩已复制 · 可以粘贴分享' : '复制失败 · 可以直接截图分享', Date.now());
      window.setTimeout(() => { clearShareNode.textContent = '复制成绩'; }, 2400);
    });
  });
  dailyOpenNode.addEventListener('click', () => {
    const id = `d${todayKey().replace(/-/g, '')}`;
    if (state?.levelId !== id) openPage(id);
  });
  // The three practice buttons are today's three pages, not a slot machine: the
  // same three for everybody, so a session has a shape and an end.
  for (const [key, node] of Object.entries(menuPracticeNodes)) {
    node.addEventListener('click', () => {
      const tier = key as Tier;
      const ids = practiceTrioIds(todayKey());
      openPage(ids[tier === 'easy' ? 0 : tier === 'medium' ? 1 : 2]);
    });
  }
  menuSoundNode.addEventListener('change', () => {
    save = { ...save, muted: !menuSoundNode.checked };
    audio.setMuted(save.muted);
    persist();
    if (!save.muted) audio.cue('menu');
  });
  menuCvdNode.addEventListener('change', () => {
    save = { ...save, cvd: menuCvdNode.checked };
    applyCvd(save.cvd);
    persist();
    // The engine owns the 3D residents, whose colour was the only cue; it has
    // to hear about the switch or the drawings and the world would disagree.
    send({ kind: 'palette', cvd: save.cvd });
  });
  menuTextSizeNode.addEventListener('change', () => {
    save = { ...save, largeText: menuTextSizeNode.checked };
    shell.dataset.largeText = save.largeText ? 'true' : 'false';
    persist();
    requestAnimationFrame(() => { renderViews(); renderCoach(); });
  });
  function clearProgress(): void {
    // Ignore pending engine snapshots while the menu stays on the cleared save.
    persistencePaused = true;
    resetAttempt();
    leaveChallengeLink();
    const at = Date.now();
    save = {
      ...emptySave(), at, muted: save.muted, largeText: save.largeText, cvd: save.cvd, coach: save.coach,
    };
    saveLocally();
    setEnding(false);
    refreshMenu();
    send({ kind: 'level', id: '01' });
  }
  menuResetNode.addEventListener('click', () => {
    confirmProgressChange(menuResetNode, '清除全部进度',
      `将清除此浏览器中的旅程成绩、每日题进度和练习记录。此操作无法撤销，设置会保留。`, clearProgress);
  });
  progressCancel.addEventListener('click', () => progressDialog.close());
  progressConfirm.addEventListener('click', () => {
    const action = confirmedProgressAction;
    if (!progressDialog.open || paused || !action) return;
    confirmedProgressAction = undefined;
    progressDialog.close();
    action();
  });
  progressDialog.addEventListener('close', () => {
    if (progressDialog.open) return;
    confirmedProgressAction = undefined;
    const invoker = progressInvoker;
    progressInvoker = undefined;
    if (!paused && invoker?.isConnected && !invoker.closest('[hidden]')) {
      invoker.focus({ preventScroll: true });
    }
  });
  endingCloseNode.addEventListener('click', () => { audio.cue('menu'); setEnding(false); });
  const isTextEntry = (target: EventTarget | null): boolean =>
    target instanceof HTMLElement
    && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
  /** Keyboard parity for the five mouse-only actions: tabbing through a 7x7
   *  sheet of 140 buttons just to reach "改写世界" is not a usable path. */
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || e.defaultPrevented || toolsNode.matches(':popover-open') || fullNoteNode.matches(':popover-open')) return;
    // A paused game takes no input, keyboard included. Browser shortcuts stay
    // untouched: reloading the page is the player's own business.
    if (paused) return;
    if (e.key === 'Escape') {
      if (progressDialog.open) return; // The native dialog handles Escape.
      if (endingOpen) { e.stopPropagation(); setEnding(false); return; }
      if (menuOpen) {
        e.stopPropagation();
        if (menuPage !== 'home') backToMenuHome();
        else if (!menuLevelsNode.disabled) setMenu(false);
        return;
      }
      if (!detailOpen) {
        // Nothing is open to dismiss, so the one thing Escape can release is the
        // pinned block: the player is done reading its three cells.
        if (pickPinned) send({ kind: 'pickClear' });
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setDetail(false);
      return;
    }
    if (menuOpen || endingOpen || progressDialog.open) {
      // Complete the aria-modal promise: keep Tab inside the visible curtain.
      if (e.key === 'Tab') {
        const dialog = progressDialog.open ? progressDialog : endingOpen ? endingScreenNode : menuNode;
        const focusables = [...dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]):not([hidden]), input:not([disabled]), summary, a[href]',
        )].filter((node) => node.getClientRects().length > 0);
        if (focusables.length) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement;
          const outside = !dialog.contains(active);
          if (e.shiftKey && (outside || active === first)) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && (outside || active === last)) { e.preventDefault(); first.focus(); }
        }
      }
      return;
    }
    // Native summary activation and scrolling belong to the visible sheet.
    // Do not submit a draft or reset the board behind the instructions.
    if (detailOpen && e.key === 'Tab') {
      const items = [...detailNode.querySelectorAll<HTMLElement>('button, summary')].filter(n => n.getClientRects().length);
      if (document.activeElement === (e.shiftKey ? items[0] : items[items.length - 1])) {
        setDetail(false);
        e.preventDefault();
      }
    }
    if (detailOpen || isTextEntry(e.target) || e.altKey || !state) return;
    const s = state;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.repeat || animating) return;
      undoNode.click();
      return;
    }
    // Zoom before the Shift gate: "+" is Shift+= on most layouts, so gating
    // first would make the most natural zoom key unreachable.
    if (!e.ctrlKey && !e.metaKey && !e.altKey
      && (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_')) {
      e.preventDefault();
      send({ kind: 'camera', action: 'zoom', zoom: e.key === '-' || e.key === '_' ? 60 : -60 });
      return;
    }
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    // One physical press buys one hint and triggers at most one navigation.
    // Camera and grid arrows keep their native repeat behaviour.
    if (e.repeat && ['enter', 'r', 'h', 'm', '[', ']'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      return;
    }
    // A focused button already handles Enter/Space natively: do not double-fire.
    // A PIXEL is the exception: clicking it leaves focus there, so a bare Enter
    // would fire its native click and UN-toggle the draft instead of committing.
    // When a draft is pending, Enter commits even from a pixel; with no draft,
    // the native toggle stays available for keyboard-only players.
    const onButton = e.target instanceof HTMLElement && !!e.target.closest('button');
    const onPixel = e.target instanceof HTMLElement && !!e.target.closest('button.pixel');
    const commitReady = !commitNode.disabled;
    const idx = s.levelTabs.findIndex((t) => t.id === s.levelId);
    // Inside a drawing the arrows belong to the sheet: a player who tabbed onto
    // a cell expects to walk the grid, not to spin the camera behind it. Locked
    // cells cannot take focus, so a move keeps going in the same direction
    // until it finds an editable cell (or runs off the edge and stays put).
    if (onPixel && e.key.startsWith('Arrow')) {
      const pixel = (e.target as HTMLElement).closest('button.pixel') as HTMLButtonElement;
      const view = pixel.dataset.view as ViewKind;
      const [cols, rows] = viewDims(view);
      const [da, db] = e.key === 'ArrowLeft' ? [-1, 0] : e.key === 'ArrowRight' ? [1, 0]
        : e.key === 'ArrowUp' ? [0, 1] : e.key === 'ArrowDown' ? [0, -1] : [0, 0];
      if (da === 0 && db === 0) return;
      e.preventDefault();
      let a = Number(pixel.dataset.a) + da;
      let b = Number(pixel.dataset.b) + db;
      while (a >= 0 && a < cols && b >= 0 && b < rows) {
        const next = pixelNodes.get(`${view}:${a},${b}`);
        if (next && !next.disabled) { next.focus({ preventScroll: true }); return; }
        a += da; b += db;
      }
      return;
    }
    switch (e.key) {
      case 'Enter':
        if (onButton && (!onPixel || !s.hasChanges)) return;
        e.preventDefault();
        if (commitReady) commitNode.click();
        break;
      case 'r': case 'R': pressReset(); break;
      case 'h': case 'H': hintBtn.click(); break;
      // The daily puzzle and practice pages live in the menu, so the menu has
      // to be reachable from inside a level without a reload.
      case 'm': case 'M': audio.cue('menu'); setMenu(true); break;
      // Camera parity: arrows orbit at roughly one mouse-drag step per press.
      // Preventing default stops arrow keys from scrolling the rail behind the
      // 3D area; the same gesture still works with the mouse for anyone who
      // prefers it. The engine clamps pitch, so repeated Up/Down cannot flip.
      case 'ArrowLeft': e.preventDefault(); send({ kind: 'camera', action: 'rotate', dx: -40, dy: 0 }); break;
      case 'ArrowRight': e.preventDefault(); send({ kind: 'camera', action: 'rotate', dx: 40, dy: 0 }); break;
      case 'ArrowUp': e.preventDefault(); send({ kind: 'camera', action: 'rotate', dx: 0, dy: -30 }); break;
      case 'ArrowDown': e.preventDefault(); send({ kind: 'camera', action: 'rotate', dx: 0, dy: 30 }); break;
      case '[': if (idx > 0) levelPrevNode.click(); break;
      case ']': if (idx >= 0) levelNextNode.click(); break;
      default: break;
    }
  };
  window.addEventListener('keydown', onKeyDown);

  // Camera: left drag rotates, right/middle drag pans, wheel zooms.
  let activeTouches = 0;
  // Touch.identifier and PointerEvent.pointerId are independent counters.
  // Keep the real pointer id for the finger left down after a pinch.
  const boardFingers = new Set<number>();
  const forgetFinger = (e: PointerEvent) => { boardFingers.delete(e.pointerId); };
  window.addEventListener('pointerup', forgetFinger, true);
  window.addEventListener('pointercancel', forgetFinger, true);
  let pinchDistance = 0;
  /** Releases the in-flight drag; also used by dispose() so window listeners
   *  can never outlive the UI or leave `dragging` stuck at true. */
  let endDrag: (() => void) | undefined;
  worldArea.addEventListener('contextmenu', (e) => e.preventDefault());
  /** Start (or restart) a rotate/pan gesture. Shared so a two-finger pinch
   *  that ends with ONE finger still on the glass can rebuild a real drag for
   *  that finger, instead of waiting for a pointerdown that never arrives. */
  function beginDrag(pointerId: number, startX: number, startY: number, pan: boolean): void {
    if (endDrag) endDrag();
    dragging = true;
    try { worldArea.setPointerCapture(pointerId); } catch { /* not capturable */ }
    let lastX = startX, lastY = startY;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId || !dragging || activeTouches >= 2) return;
      if (tapStart?.id === ev.pointerId && !pan) {
        const slop = tapStart.touch ? TAP_SLOP_TOUCH_PX : TAP_SLOP_PX;
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) <= slop) return;
        // It is a drag for the rest of this gesture, even after the
        // pointer crosses back over its starting position.
        tapStart = null;
      }
      const dx = ev.clientX - lastX, dy = ev.clientY - lastY;
      lastX = ev.clientX; lastY = ev.clientY;
      send(pan
        ? { kind: 'camera', action: 'pan', dx, dy }
        : { kind: 'camera', action: 'rotate', dx, dy });
    };
    // Listen on window, not just worldArea: releasing outside the 3D area or
    // a system gesture cancelling the pointer must still end the drag.
    const up = (ev: Event) => {
      if (ev instanceof PointerEvent && ev.pointerId !== pointerId) return;
      if (ev.type !== 'pointerup') tapStart = null;
      endDrag?.();
    };
    endDrag = () => {
      dragging = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      worldArea.removeEventListener('lostpointercapture', up);
      endDrag = undefined;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    worldArea.addEventListener('lostpointercapture', up);
  }
  // Preserve the final position even when many moves land in one frame.
  // Dropping a move in a throttle window can leave the preceding block
  // highlighted after the pointer stops over a gap or a different block.
  let pickFrame = 0;
  let pickX = 0, pickY = 0;
  function cancelHover(): void {
    if (pickFrame) cancelAnimationFrame(pickFrame);
    pickFrame = 0;
  }
  worldArea.addEventListener('pointermove', e => {
    if (dragging || e.buttons !== 0 || activeTouches >= 2 || e.pointerType === 'touch') return;
    if ((e.target as Element).closest('button')) return;
    pickX = e.clientX;
    pickY = e.clientY;
    if (pickFrame) return;
    pickFrame = requestAnimationFrame(() => {
      pickFrame = 0;
      const rect = engineCanvas()?.getBoundingClientRect();
      if (!rect?.width || !rect.height || paused || menuOpen || dragging) return;
      const u = (pickX - rect.left) / rect.width;
      const v = (pickY - rect.top) / rect.height;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) send({ kind: 'pick', u, v });
    });
  });
  const stopHover = () => {
    cancelHover();
    send({ kind: 'pickEnd' });
  };
  worldArea.addEventListener('pointerleave', stopHover);
  compassNode.addEventListener('pointerenter', stopHover);
  worldExpandNode.addEventListener('pointerenter', stopHover);
  /**
   * A tap, as opposed to a drag: the pointer went down and came back up in the
   * same place, quickly, with one finger and no pan modifier. A tap PINS the
   * block under it, which is what makes the 3D -> drawings half usable on a
   * touch screen (there is no hover there) and lets a desktop player keep the
   * three cells lit while they read the sheets.
   */
  let tapStart: { id: number; x: number; y: number; at: number; pan: boolean; touch: boolean } | null = null;
  /** A finger jitters where a mouse does not, so a touch tap gets more slop. */
  const TAP_SLOP_PX = 6;
  const TAP_SLOP_TOUCH_PX = 14;
  const TAP_MAX_MS = 600;
  worldArea.addEventListener('pointerdown', (e) => {
    if ((e.target as Element).closest('button')) return;
    if (e.pointerType === 'touch') {
      boardFingers.add(e.pointerId);
      if (boardFingers.size > 1) {
        tapStart = null;
        endDrag?.();
        return;
      }
    }
    cancelHover();
    const pan = e.button === 1 || e.button === 2 || e.ctrlKey;
    tapStart = {
      id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now(), pan,
      touch: e.pointerType !== 'mouse',
    };
    // macOS trackpad two-finger tap can look like a right click; accepted,
    // but pan is deliberately the only action for those buttons.
    beginDrag(e.pointerId, e.clientX, e.clientY, pan);
  });
  const finishTap = (e: PointerEvent): void => {
    const start = tapStart;
    tapStart = null;
    if (!start || start.pan || e.pointerId !== start.id) return;
    const slop = start.touch ? TAP_SLOP_TOUCH_PX : TAP_SLOP_PX;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > slop) return;
    if (performance.now() - start.at > TAP_MAX_MS) return;
    const canvas = engineCanvas();
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const u = (e.clientX - rect.left) / rect.width;
    const v = (e.clientY - rect.top) / rect.height;
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    pickByTouch = start.touch;
    send({ kind: 'pick', u, v, pin: true });
  };
  window.addEventListener('pointerup', finishTap);
  /** Wheel deltas arrive in pixels, lines or pages depending on the device.
   *  Normalise to pixels so a notched mouse and a trackpad zoom alike. */
  const wheelPixels = (e: WheelEvent): number =>
    e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1);
  worldArea.addEventListener('wheel', (e) => {
    e.preventDefault();
    send({ kind: 'camera', action: 'zoom', zoom: wheelPixels(e) });
  }, { passive: false });

  // Touch: two fingers pinch to zoom AND drag to pan, single finger still
  // rotates via pointer events. A phone has no right button and no Ctrl, so
  // before the midpoint travel a zoomed-in view could only be spun in place —
  // half a camera. The pan is the same pixel channel the desktop right-drag
  // uses, so the engine's clamp bounds it exactly as it bounds the mouse.
  const distance = (t: TouchList) => Math.hypot(
    t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY,
  );
  const midpoint = (t: TouchList) => ({
    x: (t[0].clientX + t[1].clientX) / 2,
    y: (t[0].clientY + t[1].clientY) / 2,
  });
  let pinchMid: { x: number; y: number } | null = null;
  worldArea.addEventListener('touchstart', (e) => {
    activeTouches = e.touches.length;
    if (activeTouches === 2) {
      endDrag?.();
      tapStart = null;
      pinchDistance = distance(e.touches);
      pinchMid = midpoint(e.touches);
    }
  }, { passive: true });
  worldArea.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 2) return;
    e.preventDefault();
    const d = distance(e.touches);
    const delta = pinchDistance - d;
    pinchDistance = d;
    const mid = midpoint(e.touches);
    const dx = pinchMid ? mid.x - pinchMid.x : 0;
    const dy = pinchMid ? mid.y - pinchMid.y : 0;
    pinchMid = mid;
    // Finger travel is much shorter than a wheel notch, hence the device
    // coefficient; both paths now feed the same pixel-based zoom channel.
    if (Math.abs(delta) > 0.5) send({ kind: 'camera', action: 'zoom', zoom: delta * 2.5 });
    // The midpoint's own travel is the pan: two fingers sliding together move
    // the view, two fingers spreading or closing zoom it, and a real gesture
    // does both at once.
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) send({ kind: 'camera', action: 'pan', dx, dy });
  }, { passive: false });
  worldArea.addEventListener('touchend', (e) => {
    const before = activeTouches;
    activeTouches = e.touches.length;
    if (activeTouches < 2) { pinchDistance = 0; pinchMid = null; }
    // A pinch that ends with one finger still down leaves no drag session:
    // that finger already had its pointerdown and will not fire another one.
    // Rebuild rotation from its current position so the gesture stays live.
    if (before >= 2 && activeTouches === 1) {
      const t = e.touches[0];
      const [id] = boardFingers;
      if (t && id !== undefined && boardFingers.size === 1) beginDrag(id, t.clientX, t.clientY, false);
    }
  }, { passive: true });
  worldArea.addEventListener('touchcancel', resetInteractionState, { passive: true });

  /** A new world must not inherit a half-finished gesture. */
  function resetInteractionState(): void {
    cancelHover();
    endDrag?.();
    activeTouches = 0;
    boardFingers.clear();
    pinchDistance = 0;
    pinchMid = null;
    tapStart = null;
    endPaint();
  }

  // The engine canvas is full-window, so its world centre sits behind the
  // right-hand rail. Measure the real 3D area and shift the image accordingly.
  //
  // SHARPNESS. The browser host allocates one physical pixel per CSS pixel and
  // offers no way to ask for the display's real density, so on a 2x screen the
  // whole 3D view was rendered at half resolution and upscaled — soft edges,
  // smeared stars. The host sizes the drawing buffer from the canvas's LAYOUT
  // box, so laying the canvas out at window x devicePixelRatio and scaling it
  // back with a transform makes the buffer land exactly on the physical
  // pixels. Capped at 2x (a 3x panel would quadruple the fill cost for a
  // difference the eye cannot use here) and at 4096px per side.
  const engineCanvas = (): HTMLCanvasElement | null =>
    document.querySelector<HTMLCanvasElement>('#app-shell > canvas');
  const canvasScale = (): number => {
    const dpr = window.devicePixelRatio || 1;
    const wanted = Math.min(Math.max(1, dpr), 2);
    const side = Math.max(window.innerWidth, window.innerHeight);
    return side * wanted > 4096 ? Math.max(1, 4096 / side) : wanted;
  };
  // alignCanvas() resizes the canvas without any window resize, and the host
  // reallocates the drawing buffer from that box a frame later. The engine only
  // re-checks its sampling density when an aspect message arrives, so a buffer
  // that grows after the last message leaves the sky on the soft variant it
  // picked while the buffer was still one pixel per CSS pixel — which is why
  // the star field vanished once the canvas started to supersample. Watch the
  // buffer itself and re-report whenever it really changes, instead of guessing
  // how many frames the host needs.
  let bufferObserver: MutationObserver | undefined;
  let bufferCanvas: HTMLCanvasElement | null = null;
  const watchBuffer = (): void => {
    const canvas = engineCanvas();
    if (!canvas || canvas === bufferCanvas) return;
    bufferObserver?.disconnect();
    bufferCanvas = canvas;
    bufferObserver = new MutationObserver(() => { sendAspect(); });
    bufferObserver.observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });
  };
  const alignCanvas = (): void => {
    const rect = worldArea.getBoundingClientRect();
    const shift = window.innerWidth / 2 - (rect.left + rect.width / 2);
    const shiftY = window.innerHeight / 2 - (rect.top + rect.height / 2);
    document.documentElement.style.setProperty('--undrawn-canvas-shift', `${Math.round(shift)}px`);
    document.documentElement.style.setProperty('--undrawn-canvas-shift-y', `${Math.round(shiftY)}px`);
    const scale = canvasScale();
    document.documentElement.style.setProperty('--undrawn-canvas-scale', String(1 / scale));
    const canvas = engineCanvas();
    if (canvas) {
      // Inline sizing also makes the engine treat the canvas as CSS-sized
      // rather than intrinsic, which is what lets the buffer follow the box.
      canvas.style.width = `${Math.round(window.innerWidth * scale)}px`;
      canvas.style.height = `${Math.round(window.innerHeight * scale)}px`;
      watchBuffer();
    }
  };
  // The host creates its canvas before this UI mounts in the normal path, but a
  // device recovery can replace it later; without the inline size the buffer
  // would silently fall back to one pixel per CSS pixel.
  const canvasObserver = new MutationObserver(() => { alignCanvas(); });
  const appShell = document.getElementById('app-shell');
  if (appShell) canvasObserver.observe(appShell, { childList: true });
  let settleFrames = 0;
  const settleCanvas = (): void => {
    if (engineCanvas()) { alignCanvas(); return; }
    if (settleFrames++ < 60) requestAnimationFrame(settleCanvas);
  };
  requestAnimationFrame(settleCanvas);
  // Moving the window to another display changes devicePixelRatio without a
  // resize event, so watch the ratio itself.
  let dprQuery: MediaQueryList | undefined;
  const onDprChange = (): void => { alignCanvas(); sendAspect(); watchDpr(); };
  function watchDpr(): void {
    dprQuery?.removeEventListener('change', onDprChange);
    dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    dprQuery.addEventListener('change', onDprChange);
  }
  watchDpr();
  // A viewport change alters both the affordable pixel size and that shift.
  // The engine realm has no DOM: report the real ratio so its projection never
  // keeps a stale 16/9 (or the size from the frame the worker was created in),
  // plus how much of the canvas the rail leaves visible, so the camera frames
  // the level inside the strip the player can actually see.
  const sendAspect = (): void => {
    const rect = worldArea.getBoundingClientRect();
    const visible = Math.min(1, Math.max(0.15, rect.width / Math.max(1, window.innerWidth)));
    const visibleY = Math.min(1, Math.max(0.15, rect.height / Math.max(1, window.innerHeight)));
    send({
      kind: 'camera', action: 'aspect', width: window.innerWidth, height: window.innerHeight, visible, visibleY,
      dpr: window.devicePixelRatio || 1,
    });
  };
  // Dragging a window edge fires resize at frame rate. Coalesce into ONE
  // measurement/render per animation frame instead of rebuilding the sheets
  // on every event.
  let resizeFrame = 0;
  const onResize = () => {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      alignCanvas(); renderViews(); sendAspect(); renderCoach();
    });
  };
  window.addEventListener('resize', onResize);
  // Dock height can change without a window resize (font load, longer copy).
  const dockObserver = new ResizeObserver(onResize);
  dockObserver.observe(dockNode);
  dockObserver.observe(preludeNode);
  dockObserver.observe(scrollNode);
  alignCanvas();
  worldArea.dataset.protocolVersion = String(UNDRAWN_PROTOCOL_VERSION);
  sendAspect();

  shell.dataset.intro = skipIntro ? 'skipped' : 'menu';
  setMenu(!skipIntro);

  send({
    kind: 'ready',
    ...(telemetry ? { telemetry: true } : {}),
    ...(motionQuery.matches ? { reducedMotion: true } : {}),
  });
  motionQuery.addEventListener('change', syncMotion);
  if (directEntry) {
    openPage(directEntry);
    if (challengeId) showToast('好友挑战 · 所有人从同一张图纸开始', Date.now());
  }
  // The engine starts in the authored palette; a returning player who left the
  // colour-vision switch on must not see one frame of the other one.
  applyCvd(save.cvd);
  send({ kind: 'palette', cvd: save.cvd });

  renderSaveStatus();
  const disposeBackups = setupBackups(shell, {
    getSave: () => save,
    getLevelIds: levelIds,
    canImport: () => !disposed && menuOpen && menuPage === 'settings' && !paused,
    confirm: (button, description, action) =>
      confirmProgressChange(button, '合并备份', description, action, false),
    apply: (merged) => {
      // Commit imports to memory only after a successful local write.
      if (!saveFile.write(merged)) {
        localSaved = false;
        renderSaveStatus();
        return false;
      }
      // A blank board can adopt a draft for this same page. Until Continue
      // restores it, the underlying empty board must not overwrite it.
      if ((!save.started && merged.started) || (!save.resume && merged.resume)) {
        openingMenu = true;
        persistencePaused = false;
      }
      save = merged;
      localSaved = true;
      renderSaveStatus();
      refreshMenu();
      return true;
    },
  });

  function syncSharedSave(): void {
    // Do not discard an unsaved local game if storage is full or disabled.
    if (disposed || !localSaved) return;
    const incoming = saveFile.readChange();
    if (!incoming) return;
    const previous = save;
    const follow = openingMenu || persistencePaused;
    const compatible = follow ? incoming : reconcileBoard(save, incoming);
    save = compatible ?? incoming;
    audio.setMuted(save.muted);
    if (previous.cvd !== save.cvd) {
      applyCvd(save.cvd);
      send({ kind: 'palette', cvd: save.cvd });
    }
    if (previous.largeText !== save.largeText) {
      shell.dataset.largeText = save.largeText ? 'true' : 'false';
      onResize();
    }
    if (!compatible || (follow && menuIntroNode.textContent !== menuIntroText)) {
      menuIntroNode.textContent = incoming.started
        ? '另一个页面更新了进度，继续时会载入最新图纸。' : '另一个页面已清除进度。';
    }
    if (!compatible) {
      // Same puzzle edited elsewhere, or an explicit reset. Load the
      // current record on Continue, never echo a stale engine snapshot.
      openingMenu = true;
      persistencePaused = true;
      endingPending = false;
      if (progressDialog.open) progressDialog.close();
      if (endingOpen) setEnding(false);
      setMenu(true);
    } else {
      if (menuOpen) refreshMenu();
      if (previous.coach !== save.coach) renderCoach();
    }
  }
  const onStorage = (e: StorageEvent): void => {
    if (e.storageArea === storage && (e.key === SAVE_KEY || e.key === null)) syncSharedSave();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', syncSharedSave);

  // Keep an open menu in sync at local midnight, including after a sleeping
  // tab wakes up. The puzzle in progress still belongs to its original date.
  let calendarDay = todayKey();
  let calendarTimer = 0;
  const syncCalendar = (): void => {
    window.clearTimeout(calendarTimer);
    if (disposed || document.visibilityState === 'hidden') return;
    const today = todayKey();
    if (calendarDay !== today) {
      calendarDay = today;
      if (menuOpen) refreshMenu();
      liveRenderKey = '';
      render();
    }
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    calendarTimer = window.setTimeout(syncCalendar, Math.max(100, midnight.getTime() - Date.now() + 50));
  };
  syncCalendar();
  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') syncSharedSave();
    setPaused(document.visibilityState === 'hidden');
    syncCalendar();
  };
  document.addEventListener('visibilitychange', onVisibility);
  if (document.visibilityState === 'hidden') setPaused(true);

  return {
    dispose() {
      // The App may tear the UI down more than once during a hot reload.
      if (disposed) return;
      disposed = true;
      disposeBackups();
      window.clearTimeout(calendarTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', syncSharedSave);
      endDrag?.();
      if (toastTimer) window.clearTimeout(toastTimer);
      if (transitionTimer) window.clearTimeout(transitionTimer);
      motionQuery.removeEventListener('change', syncMotion);
      audio.dispose();
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointermove', onPaintMove);
      window.removeEventListener('pointerup', finishTap);
      window.removeEventListener('pointerup', forgetFinger, true);
      window.removeEventListener('pointercancel', forgetFinger, true);
      window.removeEventListener('pointerdown', cancelMultitouch, true);
      window.removeEventListener('pointerup', endPaint);
      window.removeEventListener('pointercancel', endPaint);
      window.removeEventListener('blur', resetInteractionState);
      dockObserver.disconnect();
      canvasObserver.disconnect();
      bufferObserver?.disconnect();
      bufferObserver = undefined;
      bufferCanvas = null;
      dprQuery?.removeEventListener('change', onDprChange);
      const canvas = engineCanvas();
      if (canvas) { canvas.style.width = ''; canvas.style.height = ''; }
      document.documentElement.style.removeProperty('--undrawn-canvas-shift');
      document.documentElement.style.removeProperty('--undrawn-canvas-shift-y');
      document.documentElement.style.removeProperty('--undrawn-canvas-scale');
      port.removeEventListener('message', onMessage);
      if (viewportMeta && viewportContent !== null) viewportMeta.setAttribute('content', viewportContent);
      shell.remove();
      style.remove();
    },
  };
}
