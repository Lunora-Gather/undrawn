/** Browser-realm DOM controller for the three drawing editors and HUD. */
import type { GameHost } from '@forgeax/engine/app';
import type {
  UiMessage, EngineToUi, EngineMessage, AnimationPhase, HintCell, HintMessage, LevelStatic,
} from './protocol.ts';
import type { Mechanic, ViewKind } from '../core/types.ts';
import {
  dateKeyFromLevelId, isCampaignLevelId, isDailyLevelId, isPracticeLevelId, parseGeneratedLevelId,
} from '../core/level-id.ts';
import { dailyTier, practiceLevelId, TIERS, weeklyTheme, type Tier } from '../core/generator.ts';
import { practiceTrioIds, shiftDateKey } from '../core/level-id.ts';
import { UNDRAWN_CHANNEL, UNDRAWN_PROTOCOL_VERSION } from './protocol.ts';
import { controlStyles, glyph } from './controls.ts';
import { createAudio } from './audio.ts';
import {
  allCleared, browserStorage, dailyCleared, emptySave, hasProgress, mendAvailable,
  mendedToday, practiceTrio, readSave, reconcileCloudSave, recordClearWithPar, saveLevelIsValid,
  visibleStreak, weekProgress, writeSave, type SaveData,
} from './save.ts';
import {
  cloudRead, cloudWrite, currentUser, log, parseCloudSave, platformBridge, reportPlayable,
} from './platform.ts';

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
  intersection: '关闭一格会移除这条线上的可改写方块',
  ghost: '保护空间必须留空 · 草稿期就会标红冲突',
  'multi-resident': '多位居民同时寻路 · 一次改写可能只送达部分人',
  checkpoint: '依次抵达同色菱形检查点，最后前往星纹终点',
  'time-rewrite': '同一格要反复改写 · 时间才是第四张图纸',
  phase: '相位一次只亮一组 · 混开会撞出幽灵方块',
  return: '绕回原点不等于重来 · 抵达过的桥还要再亮一次',
  height: '主视图和侧视图的行号表示高度 · 桥面要齐平，头顶留一格',
};

function ruleFacts(s: Snapshot): { facts: string; points: string[] } {
  const views = ['F', 'T', 'S'] as const;
  const editable = views.reduce((n, v) => n + s.views[v].editable.length, 0);
  const parts = [`${editable} 格可改写`];
  if (s.mechanics.includes('ghost')) parts.push(`${s.protectedCount} 处保护空间`);
  if (s.mechanics.includes('checkpoint')) parts.push(`${s.checkpointCount} 个检查点`);
  parts.push(`最少 ${s.minWrites} 次改写`);
  const points = s.mechanics.map((m) => MECHANIC_RULES[m] ?? '本关新增机制');
  return { facts: parts.join(' · '), points };
}

export interface UiController {
  dispose(): void;
}

/** Where the player's save lives right now, as the menu's one line tells it. */
type CloudState = 'local' | 'syncing' | 'synced' | 'failed';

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
  const skipIntro = quickPlay || challengeId !== undefined;
  /** `?turn=0` silences the page-turn veil for screenshot harnesses, which
   *  capture frames right after a level switch. Players never need it. */
  const turnOff = params.get('turn') === '0';
  /** OS preference: skip the 3D rebuild / walking interpolation entirely. */
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const syncMotion = (): void => send({ kind: 'motion', reduced: motionQuery.matches });
  const storage = browserStorage();
  let save: SaveData = readSave(storage);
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
  /** Platform pause. A paused game takes no input and advances no animation. */
  let paused = false;
  let playableReported = false;
  /** Writes are enabled only after a successful, compatible cloud read. */
  let cloudEnabled = false;
  let cloudTimer = 0;
  let cloudState: CloudState = 'local';
  let localSaved = !!storage;
  let platformAccountId = '';
  let platformName = '';
  let disposed = false;
  const send = (msg: UiMessage) => {
    // A paused game takes no input. The pause message itself must still pass,
    // and so must a viewport resize: it only keeps the projection honest.
    if (paused && msg.kind !== 'pause' && !(msg.kind === 'camera' && msg.action === 'aspect')) return;
    port.postMessage({
      channel: UNDRAWN_CHANNEL, version: UNDRAWN_PROTOCOL_VERSION, ...msg,
    });
  };

  const style = document.createElement('style');
  style.textContent = CSS + controlStyles;
  root.appendChild(style);

  const shell = document.createElement('div');
  shell.className = 'undrawn-ui';
  shell.dataset.largeText = save.largeText === true ? 'true' : 'false';
  // TEMPLATE is a static, author-controlled literal with NO interpolation.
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
  const detailBadgeNode = el<HTMLElement>('#detail-badge');
  const detailGoalNode = el<HTMLElement>('#detail-goal');
  const detailFactsNode = el<HTMLElement>('#detail-facts');
  const detailPointsNode = el<HTMLElement>('#detail-points');
  const phaseDetailNode = el<HTMLDetailsElement>('#phase-detail');
  const phaseDetailRowsNode = el<HTMLElement>('#phase-detail-rows');
  const clearCardNode = el<HTMLElement>('#clear-card');
  const clearNextNode = el<HTMLElement>('#clear-next');
  const clearHookNode = el<HTMLButtonElement>('#clear-hook');
  const clearShareNode = el<HTMLButtonElement>('#clear-share');
  const clearMiniNode = el<HTMLElement>('#clear-mini');
  const clearSummaryNode = el<HTMLElement>('#clear-summary');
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
  const fullNoteNode = el<HTMLElement>('#full-note');
  const a11yDiagnosisNode = el<HTMLElement>('#a11y-diagnosis');
  const animNode = el<HTMLElement>('#anim-status');
  const animTextNode = el<HTMLElement>('#anim-text');
  const compassNode = el<HTMLElement>('#compass');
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
  const accountNode = el<HTMLElement>('#menu-account');
  const userNode = el<HTMLElement>('#menu-user');
  const cloudNode = el<HTMLElement>('#menu-cloud');
  const endingCloseNode = el<HTMLButtonElement>('#ending-close');
  const endingReplayNode = el<HTMLButtonElement>('#ending-replay');
  // Platform seam. The non-Pack platform entry registers the lifecycle adapter
  // BEFORE the engine bundle loads; `bridge.apply` is installed below, once the
  // game can actually answer it, and a pause that arrived early is applied then.
  const bridge = platformBridge();

  let state: Snapshot | undefined;
  /** Privacy-light session facts for the platform analytics channel. */
  let levelEnteredAt = 0;
  let levelCommits = 0;
  let levelHintPresses = 0;
  let prevWrites = 0;
  let bootLogged = false;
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
  const mobileFocus = (): boolean => window.innerWidth <= 560;
  // Keep the side-by-side world on a short landscape phone. Only the
  // editor needs to switch to the existing single-sheet controls.
  const singleSheet = (): boolean => mobileFocus()
    || (window.innerWidth <= 1100 && window.innerHeight <= 560);

  /** The full rule sheet is one click away at every level and viewport. It is
   *  the safety net for a rail too short for even the mini plate. */
  const setDetail = (open: boolean): void => {
    const restore = detailOpen && !open && detailNode.contains(document.activeElement);
    detailOpen = open;
    detailNode.hidden = !open;
    // The sheet is now a content-height popover, so the rail plate behind it
    // would otherwise show the same rules twice below the sheet's bottom edge.
    shell.dataset.detail = open ? 'open' : '';
    toggleNode.setAttribute('aria-expanded', String(open));
    toggleNode.classList.toggle('active', open);
    if (open) {
      detailNode.scrollTop = 0;
      detailNode.querySelector('button')?.focus({ preventScroll: true });
    } else if (restore) toggleNode.focus({ preventScroll: true });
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

  /**
   * Rotate the 3-axis compass from the engine's live camera heading. Each
   * world axis is coloured by the drawing that FIXES it, so the player can read
   * "looking down Y = top view T(x,z)" straight off the widget. Screen layout:
   * the camera sits at direction d from the target; right/up span the screen;
   * an axis pointing AT the camera projects short and is drawn as a hub dot.
   */
  function renderHeading(yaw: number, pitch: number, distance: number, aspect: number): void {
    worldArea.dataset.cameraDistance = String(distance);
    worldArea.dataset.cameraAspect = String(aspect);
    const sy = Math.sin(yaw), cy = Math.cos(yaw);
    const sp = Math.sin(pitch), cp = Math.cos(pitch);
    // Camera offset direction (target -> eye), matching engine.applyCamera().
    const dir = [cp * sy, sp, cp * cy] as const;
    // Screen basis from quat.fromLookAt(pos, target, +Y): right = d x +Y,
    // up = right x d. Project each world axis onto it.
    const right = [cy, 0, -sy] as const;
    const up = [-sp * sy, cp, -sp * cy] as const;
    const radius = 34;
    const axes = ['x', 'y', 'z'] as const;
    const worldAxis = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } as const;
    for (const k of axes) {
      const a = worldAxis[k];
      const px = a[0] * right[0] + a[1] * right[1] + a[2] * right[2];
      const py = -(a[0] * up[0] + a[1] * up[1] + a[2] * up[2]); // SVG y is down
      const depth = a[0] * dir[0] + a[1] * dir[1] + a[2] * dir[2];
      // Foreshorten an axis that points toward/away from the eye; clamp so the
      // label never collapses onto the hub.
      const foreshorten = Math.max(0.28, Math.sqrt(Math.max(0, 1 - depth * depth)));
      const len = radius * foreshorten;
      const norm = Math.hypot(px, py) || 1;
      const ex = 50 + (px / norm) * len;
      const ey = 50 + (py / norm) * len;
      const line = compassAxes[k];
      line.setAttribute('x2', ex.toFixed(2));
      line.setAttribute('y2', ey.toFixed(2));
      // A near-horizontal axis (>|0.3| vertical) gets its label to the side;
      // otherwise keep it at the tip but nudge clear of the ring.
      const label = compassLabels[k];
      const lx = 50 + (px / norm) * (radius + 11);
      const ly = 50 + (py / norm) * (radius + 11);
      label.setAttribute('x', Math.max(6, Math.min(94, lx)).toFixed(2));
      label.setAttribute('y', Math.max(8, Math.min(96, ly + 3)).toFixed(2));
    }
    // Which drawing does the eye look straight down? Largest |axis·dir| wins.
    const aligned: Record<'x' | 'y' | 'z', number> = {
      x: Math.abs(dir[0]), y: Math.abs(dir[1]), z: Math.abs(dir[2]),
    };
    const dominant = axes.reduce((best, k) => aligned[k] > aligned[best] ? k : best, 'y');
    const viewByAxis = {
      x: { key: 'S', text: '侧视 S(z,y)', tone: 'purple' },
      y: { key: 'T', text: '俯视 T(x,z)', tone: 'gold' },
      z: { key: 'F', text: '主视 F(x,y)', tone: 'blue' },
    } as const;
    const view = viewByAxis[dominant];
    compassViewNode.textContent = view.text;
    compassNode.dataset.view = view.key;
    compassNode.dataset.tone = view.tone;
    compassNode.dataset.aligned = aligned[dominant].toFixed(2);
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
      bootLoadingNode.hidden = true;
      if (!bootLogged) {
        bootLogged = true;
        log('info', 'undrawn.boot', {
          levels: data.static.levelTabs.length,
          domReadyMs: Math.round(performance.now()),
          viewport: [window.innerWidth, window.innerHeight],
          dpr: window.devicePixelRatio || 1,
        });
      }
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
    // The first rendered snapshot is the moment the game can actually be
    // played, so it is the only honest place to tell the host so.
    if (!playableReported) {
      playableReported = true;
      reportPlayable();
      log('info', 'undrawn.playable', { level: data.levelId });
    }
  }

  /** Cross-cutting reactions to a fresh snapshot: interaction reset on level
   *  change, persistent progress, audio cues and the transition veil. Hoisted
   *  so the message handler above can call it. */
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

  /** Every write is stamped: the stamp is what lets a second device tell a
   *  newer setting from an older one when the two saves are merged. */
  function saveLocally(): void {
    const ok = writeSave(storage, save);
    if (ok === localSaved) return;
    localSaved = ok;
    renderAccount();
  }

  function persist(): void {
    save = { ...save, at: Date.now() };
    saveLocally();
    scheduleCloud();
  }

  const CLOUD_TEXT: Record<CloudState, string> = {
    local: '本地存档',
    syncing: '云存档 · 同步中…',
    synced: '云存档 · 已同步',
    failed: '云存档 · 暂时连不上，进度先存在本机',
  };

  /** The one line that names the account and the save's home. */
  function renderAccount(): void {
    userNode.textContent = platformName;
    const unsaved = !localSaved && (cloudState === 'local' || cloudState === 'failed');
    cloudNode.textContent = unsaved ? '存档不可用，退出后进度可能丢失' : CLOUD_TEXT[cloudState];
    cloudNode.dataset.state = unsaved ? 'failed' : cloudState;
  }

  /** A rewrite bursts several persists in a row; the cloud only needs the last. */
  function scheduleCloud(): void {
    if (!cloudEnabled) return;
    if (cloudTimer) window.clearTimeout(cloudTimer);
    cloudState = 'syncing';
    renderAccount();
    cloudTimer = window.setTimeout(() => { cloudTimer = 0; void pushCloud(); }, 1200);
  }

  /** Writes go out strictly in order, each carrying the save it was queued
   *  with, so an older snapshot can never land after a newer one. */
  let cloudChain: Promise<void> = Promise.resolve();
  function pushCloud(): Promise<void> {
    if (!cloudEnabled) return cloudChain;
    if (cloudTimer) { window.clearTimeout(cloudTimer); cloudTimer = 0; }
    cloudState = 'syncing';
    renderAccount();
    const snapshot = save;
    cloudChain = cloudChain.then(async () => {
      const ok = await cloudWrite(snapshot);
      if (disposed || snapshot !== save) return;
      cloudState = ok ? 'synced' : 'failed';
      renderAccount();
    });
    return cloudChain;
  }

  /**
   * Boot-time reconciliation with the platform's cloud copy.
   *
   * The local save is what the player has been looking at, so it stays the
   * working copy; the cloud copy is merged INTO it as a union, which is why a
   * page cleared on another device is already cleared here. A pending local
   * clear only takes precedence over an older copy for the same account.
   */
  async function syncFromCloud(): Promise<void> {
    const account = await currentUser();
    if (disposed) return;
    if (!account) {
      cloudState = 'local';
      renderAccount();
      return;
    }
    platformAccountId = account.id;
    platformName = account.name;
    cloudState = 'syncing';
    renderAccount();
    const read = await cloudRead();
    if (disposed) return;
    if (!read.ok) {
      cloudState = 'failed';
      renderAccount();
      return;
    }
    if (read.value === null || read.value === undefined) {
      // Nothing up there yet: this device's progress becomes the first copy.
      cloudEnabled = true;
      if (hasProgress(save) || (save.at ?? 0) > 0) {
        await pushCloud();
      } else {
        cloudState = 'synced';
        renderAccount();
      }
      return;
    }
    const remote = parseCloudSave(read.value);
    if (!remote) {
      // Written by a build that knows more than this one: never overwrite it.
      cloudState = 'failed';
      renderAccount();
      log('warn', 'undrawn.cloud.unreadable', {});
      return;
    }
    save = reconcileCloudSave(save, remote, account.id);
    saveLocally();
    audio.setMuted(save.muted);
    if (cvdOn !== save.cvd) {
      applyCvd(save.cvd);
      send({ kind: 'palette', cvd: save.cvd });
    }
    liveRenderKey = '';
    refreshMenu();
    if (state) render();
    cloudEnabled = true;
    await pushCloud();
  }

  /**
   * The platform's pause, applied for real: the engine stops stepping, input
   * is dropped, audio freezes and the veil says so. Nothing here is cosmetic —
   * a pause that only changed a flag would let a rewrite finish behind the
   * player's back, which is exactly what the platform is asking us not to do.
   */
  function setPaused(value: boolean): void {
    if (value === paused) return;
    paused = value;
    if (paused) { toolsNode.hidePopover(); fullNoteNode.hidePopover(); }
    bridge.paused = value; // the adapter's getState() reads this seam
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
    log('debug', 'undrawn.pause', { paused: value });
  }

  function levelIds(): string[] { return state ? state.levelTabs.map((t) => t.id) : []; }

  /** Human label for any level id, including the generated pages the tab row
   *  knows nothing about. Never shows a raw `d20261207` to a player. */
  function levelLabel(id: string): string {
    if (isCampaignLevelId(id)) return state?.levelTabs.find((t) => t.id === id)?.label ?? id;
    const spec = parseGeneratedLevelId(id);
    if (spec?.kind === 'daily') {
      const [, month, day] = spec.dateKey.split('-');
      return `每日一题 · ${Number(month)}月${Number(day)}日`;
    }
    if (spec?.kind === 'practice') {
      const label = practiceTrioIds(todayKey()).some((page) => page === id) ? '今日练习' : '随机练习';
      return `${label} · ${TIERS[spec.tier].label}`;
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
    const resume = openingMenu && levelId === save.levelId ? save.resume : undefined;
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
    for (const panel of shell.querySelectorAll<HTMLElement>('.view-panel')) {
      const view = panel.dataset.view as ViewKind;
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
    return !!save.resume || save.cleared.length > 0 || Object.keys(save.best).length > 0 || !!state?.hasChanges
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
    menuIntroNode.hidden = canContinue;
    menuRestartNode.hidden = !canContinue;
    if (menuPage === 'home' && menuOpen && !menuNode.hidden && !endingOpen && !paused && !progressDialog.open
      && (primaryBecameAvailable || !menuNode.contains(active))) {
      const primary = canContinue ? menuContinueNode : menuStartNode;
      primary.focus({ preventScroll: true });
    }
    const startLabel = needsRestartConfirmation ? '重开战役…' : '开始战役';
    menuStartLabel.textContent = startLabel;
    menuRestartNode.textContent = startLabel;
    if (needsRestartConfirmation) menuRestartNode.setAttribute('aria-haspopup', 'dialog');
    else menuRestartNode.removeAttribute('aria-haspopup');
    menuLevelsNode.disabled = openingMenu || persistencePaused;
    const label = state?.levelTabs.find((t) => t.id === save.levelId)?.label ?? '';
    const replaying = isDailyLevelId(save.levelId) && dailyCleared(save, dateKeyFromLevelId(save.levelId));
    const progress = replaying && save.resume ? ' · 重玩中' : save.resume?.writes.length ? ` · 已改写 ${save.resume.writes.length} 次`
      : save.resume ? ' · 进行中' : '';
    menuContinueLabel.textContent = canContinue ? (label || levelLabel(save.levelId)) + progress : '暂无进度';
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
      if (id === (openingMenu ? (canContinue ? save.levelId : undefined) : state?.levelId)) btn.setAttribute('aria-current', 'step');
      else btn.removeAttribute('aria-current');
      btn.title = flawless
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
        ? `今天还没做 · 连续 ${streak} 天仍在延续`
        : '每天一题，全部人同一张图纸';
    menuDailyNode.textContent = state?.levelId === `d${today.replace(/-/g, '')}` && !state.complete
      ? '返回今日一题'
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
    menuPracticeLabelNode.textContent = trio.complete
      ? `今日三题 · ${trio.count}/${trio.goal} 已完成`
      : `今日三题 · ${trio.count}/${trio.goal}`;
    (['easy', 'medium', 'hard'] as const).forEach((tier, i) => {
      const node = menuPracticeNodes[tier];
      const writes = trio.done[trio.ids[i]];
      const done = writes !== undefined;
      node.textContent = done ? `${TIERS[tier].label} ✓` : TIERS[tier].label;
      node.classList.toggle('done', done);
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
  function confirmProgressChange(invoker: HTMLButtonElement, title: string, description: string, action: () => void): void {
    if (paused || progressDialog.open) return;
    progressInvoker = invoker;
    confirmedProgressAction = action;
    progressTitle.textContent = title;
    progressDescription.textContent = description;
    progressConfirm.textContent = title;
    progressDialog.showModal();
    progressCancel.focus({ preventScroll: true });
  }
  function showMenuPage(page: MenuPage): void {
    menuPage = page;
    menuCard.dataset.page = page;
    menuHomeNode.hidden = page !== 'home';
    menuBackNode.hidden = page === 'home';
    for (const [key, item] of Object.entries(menuPages)) item.panel.hidden = key !== page;
    menuArchiveNode.open = false;
    menuCard.scrollTop = 0;
  }

  function backToMenuHome(): void {
    if (menuPage === 'home') return;
    const entry = menuPages[menuPage].entry;
    showMenuPage('home');
    entry.focus({ preventScroll: true });
  }

  function setMenu(open: boolean, page: MenuPage = 'home', destination?: HTMLElement): void {
    if (open) { toolsNode.hidePopover(); fullNoteNode.hidePopover(); }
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
      mobileView = (['F', 'T', 'S'] as const).find((view) => s.views[view].editable.length) ?? 'F';
      if (prevLevel) {
        log('info', 'undrawn.level_leave', {
          level: prevLevel, complete: prevComplete, writes: prevWrites,
          hints: levelHintPresses, sessionMs: Date.now() - levelEnteredAt,
        });
      }
      levelEnteredAt = Date.now();
      levelCommits = 0;
      levelHintPresses = 0;
      const spec = parseGeneratedLevelId(s.levelId);
      log('info', 'undrawn.level_start', {
        level: s.levelId, par: s.minWrites, mechanics: s.mechanics,
        tier: spec?.kind === 'daily' ? dailyTier(spec.dateKey) : spec?.kind === 'practice' ? spec.tier : 'campaign',
      });
    }
    if (s.resumedHints !== undefined) hintsUsed = s.resumedHints;
    if (changedLevel) { playTransition(s.levelId); audio.cue('level'); }
    const arrived = s.residents.filter((r) => r.arrived).length;
    if (!changedLevel && prevLevel !== '' && arrived > prevArrived) audio.cue('arrive');
    if (prevConflict === 0 && s.conflictReasons.length > 0) audio.cue('conflict');
    if (s.resumedHints === undefined && s.writes > prevWrites) {
      levelCommits += s.writes - prevWrites;
      log('info', 'undrawn.commit', {
        level: s.levelId, writes: s.writes, draftCells: s.draftEditCount,
        conflicts: s.conflictReasons.length, sessionMs: Date.now() - levelEnteredAt,
      });
    }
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
      log('info', 'undrawn.clear', {
        level: s.levelId, writes: s.writes, par: s.minWrites, hints: hintsUsed,
        attempts: levelCommits, sessionMs: Date.now() - levelEnteredAt,
      });
      if (!was && allCleared(save, ids) && !quickPlay) {
        if (animating) endingPending = true;
        else setEnding(true);
      }
    }
    prevComplete = s.complete;
    prevConflict = s.conflictReasons.length;
    prevArrived = arrived;
    prevLevel = s.levelId;
    prevWrites = s.writes;
    // The menu is a choice point: while it is open, the engine's fresh L01
    // must NEVER overwrite the saved level. Only a session the player has
    // actually started tracks subsequent level changes.
    if (!persistencePaused && !menuOpen && save.started && s.levelId !== save.levelId) {
      save = { ...save, levelId: s.levelId, resume: undefined };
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
      : data.voxels > 0
        ? `世界重构中 · ${data.voxels} 个方块正在成形 / 消解`
        : '世界重构完成 · 场景正在收束';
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
      const chrome = preludeNode.offsetHeight + mobileViewsNode.offsetHeight
        + dockNode.offsetHeight + 48;
      const H = mobileFocus() ? Math.max(120, window.innerHeight - worldShare(rows) - chrome)
        : Math.max(120, scrollNode.clientHeight - preludeNode.offsetHeight - mobileViewsNode.offsetHeight
          - (state?.complete ? 58 : 12));
      // Include the panel, grid borders and the coordinate column. WebKit
      // can clip a max-content panel at the last column before the overflow pass.
      const fixedW = 2 * (6 + 1 + 4 + 1) + 15 + cols * 2;
      const fixedH = 20 + 2 * 4 + 13 + (rows + 1) * 2 + 10;
      const cell = Math.max(mobileFocus() ? phoneCellMin() : CELL_MIN, Math.min(MOBILE_CELL_MAX,
        Math.floor(Math.min((W - fixedW) / cols, (H - fixedH) / rows))));
      return { layout: 'c', cell };
    }
    const [cf, rf] = viewDims('F');
    const [ct, rt] = viewDims('T');
    const [cs, rs] = viewDims('S');
    const compact = window.innerHeight <= 680;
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
    if (s.levelId === '01' && s.complete && !save.coach) {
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
      // The vertical lanes keep the ring's own left edge (a tip that starts
      // further left would point at nothing) and the side lanes keep its row.
      // Clamping is what makes a spot legal, so it happens BEFORE the bounds
      // test below — an unclamped spot next to the shell's edge used to be
      // rejected outright, which pushed the tip onto the dock.
      const minX = Math.max(edge, scrollNode.getBoundingClientRect().left - shellRect.left + edge);
      const clampX = (x: number): number => Math.max(minX, Math.min(x, shellRect.width - w - edge));
      const clampY = (y: number): number => Math.max(edge, Math.min(y, shellRect.height - h - edge));
      const mid = top + height / 2 - h / 2;
      // Step two points at Commit. Its callout must clear the entire
      // draft bar, including the counter on the left.
      const above = step === 1 && !draftToolsNode.hidden
        ? dockNode.getBoundingClientRect().top - shellRect.top : top;
      const spots: TipSpot[] = [
        { side: 'below', x: clampX(left), y: top + height + gap, w, h, cost: 0 },
        { side: 'above', x: clampX(left), y: above - gap - h, w, h, cost: 0 },
        { side: 'right', x: left + width + gap, y: clampY(mid), w, h, cost: 0 },
        { side: 'left', x: left - gap - w, y: clampY(mid), w, h, cost: 0 },
      ];
      if (step === 0 && viewsHost.classList.contains('tutorial')) {
        spots.unshift({ side: 'above', x: clampX(left + (width - w) / 2),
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
   * Three density tiers for the closing plate. Its height comes from flex
   * leftover space rather than its content, so switching tiers cannot start a
   * ResizeObserver feedback loop. The lyrical ending stays in the 3D overlay;
   * the rail carries facts and navigation, never a duplicate of that line.
   */
  function updateClearMode(): void {
    const solved = !!state && state.complete && !animating;
    if (!solved) { noteNode.dataset.mode = 'rule'; return; }
    const h = noteNode.clientHeight;
    noteNode.dataset.mode = h >= 150 ? 'full' : h >= 62 ? 'compact' : 'mini';
  }

  /** Does the closing card fit the PLATE? The card is a flex child, so it can
   *  shrink below its content (`min-height: 0`) and a stale tier then pushes
   *  the head and the "next level" line past the plate, where the rail-note's
   *  overflow:hidden clips them. Measuring the card against ITSELF can never
   *  see that; the painted geometry of the first and last visible child can,
   *  and the outer-height check keeps the tier honest before it paints. */
  function clearFits(): boolean {
    const note = noteNode.getBoundingClientRect();
    const kids = Array.from(clearCardNode.children)
      .map((kid) => kid.getBoundingClientRect())
      .filter((rect) => rect.height > 0);
    if (kids.length) {
      if (kids[0].top < note.top - 0.5) return false;
      if (kids[kids.length - 1].bottom > note.bottom + 0.5) return false;
    }
    const cs = getComputedStyle(clearCardNode);
    const outer = clearCardNode.scrollHeight
      + parseFloat(cs.marginTop || '0') + parseFloat(cs.marginBottom || '0');
    return outer <= noteNode.clientHeight + 1;
  }
  function fitClearCard(): void {
    if (!state?.complete || animating) return;
    updateClearMode();
    delete clearCardNode.dataset.fit;
    if (noteNode.dataset.mode === 'mini' || clearFits()) return;
    noteNode.dataset.mode = 'compact';
    clearCardNode.dataset.fit = 'slim';
    if (!clearFits()) noteNode.dataset.mode = 'mini';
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
    const conflicts = new Set<string>();
    for (const voxel of s.conflicts) {
      const [x, y, z] = voxel.split(',');
      conflicts.add(`F:${x},${y}`);
      conflicts.add(`T:${x},${z}`);
      conflicts.add(`S:${z},${y}`);
    }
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
        wanted.add(`F:${x},${y}`);
        wanted.add(`T:${x},${z}`);
        wanted.add(`S:${z},${y}`);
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

  /**
   * One hint press, shared by the button and the `H` key so the keyboard can
   * never buy more than the button would. A press either escalates the hint
   * already on screen or asks the engine for one; the button's disabled state
   * is the authority on whether asking makes sense at all.
   */
  function rememberAttempt(): void {
    if (!state || openingMenu || persistencePaused || !save.started || save.levelId !== state.levelId) return;
    const resume = state.checkpoint && !state.complete && (state.writes || state.hasChanges || state.canUndoDraft || hintsUsed)
      ? { ...state.checkpoint, hints: hintsUsed } : undefined;
    if (!resume && !save.resume) return;
    // A palette sync or camera message can repeat an identical snapshot.
    // A local pencil stroke must not trigger cloud writes or win settings merges.
    if (JSON.stringify(resume) === JSON.stringify(save.resume)) return;
    save = { ...save, resume };
    saveLocally();
  }

  function noteHint(tier: number): void {
    rememberAttempt();
    levelHintPresses += 1;
    log('info', 'undrawn.hint', { level: state?.levelId ?? '', tier, sessionMs: Date.now() - levelEnteredAt });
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
        noteHint(hintTier);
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
    audio.cue('reset');
    resetAttempt();
    send({ kind: 'reset' });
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
    noteHint(1);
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
              send({ kind: 'hoverEnd' });
              setReadout(READOUT_DEFAULT);
            });
            pixel.addEventListener('pointerdown', (event) => {
              if (event.button !== 0 || animating) return;
              event.preventDefault();
              if (event.pointerType === 'mouse') {
                paintValue = !pixel.classList.contains('on');
                lastPaintKey = `${view}:${key}`;
                audio.cue('toggle');
                send({ kind: 'paint', view, a: col, b: row, on: paintValue });
              } else {
                audio.cue('toggle');
                send({ kind: 'toggle', view, a: col, b: row });
              }
            });
            pixel.addEventListener('click', (event) => {
              // Mouse/touch clicks were already painted by pointerdown. A
              // keyboard or assistive-technology click has detail === 0.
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
  const endPaint = (): void => { paintValue = undefined; lastPaintKey = ''; };
  window.addEventListener('pointermove', onPaintMove);
  window.addEventListener('pointerup', endPaint);
  window.addEventListener('pointercancel', endPaint);
  window.addEventListener('blur', resetInteractionState);

  function applyMobileFocus(): void {
    const focused = singleSheet();
    shell.dataset.mobileFocus = String(focused);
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
  /** Room a phone hands the closing plate once a level is solved. */
  const PLATE_ROOM = 150;
  /**
   * The reward moment used to exist only on desktop: the strip took every pixel
   * the sheet and the dock left, so the plate's note area was zero tall and a
   * phone player saw nothing but the dock's 下一关. The strip now gives up what
   * the plate needs — but never below WORLD_MIN, so a short phone keeps the
   * plate's one-line tier instead of pushing the editor below the fold.
   */
  function mobilePlateRoom(base: number): number {
    if (!state || !state.complete || animating) return 0;
    return Math.max(0, Math.min(PLATE_ROOM, window.innerHeight - base - worldMin(viewDims(mobileView)[1])));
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

  const sheetTabs = [...mobileViewsNode.querySelectorAll<HTMLButtonElement>('button')];
  for (const [index, btn] of sheetTabs.entries()) {
    btn.id = 'tab-' + btn.dataset.view;
    btn.addEventListener('keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      const n = sheetTabs.length;
      const to = event.key === 'ArrowRight' ? (index + 1) % n : event.key === 'ArrowLeft' ? (index + n - 1) % n
        : event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : -1;
      if (to < 0) return;
      event.preventDefault();
      sheetTabs[to].focus({ preventScroll: true });
      sheetTabs[to].click();
    });
    btn.addEventListener('click', () => {
      const view = btn.dataset.view as ViewKind | undefined;
      if (!view || view === mobileView) return;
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
    // The breakpoint changes both header and dock measurements.
    applyMobileFocus();
    updateClearMode();
    const { layout, cell } = chooseLayout();
    if (toolsNode.matches(':popover-open')) positionTools();
    fitNote();
    // Keep practice available on phones, whose compact header has no objective row.
    const practiceHome = mobileFocus() ? toolsNode : goalNode.parentElement!;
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
    // A different layout changes the plate's leftover height. Recompute both
    // tiers in the same frame so the full card never flashes as compact.
    updateClearMode();
    fitClearCard();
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
    const extra = points.length - 1;
    const board = Math.max(...state.size) > 5 ? 'wide' : 'small';
    if (shell.dataset.board !== board) {
      shell.dataset.board = board;
      alignCanvas();
      sendAspect();
    }
    goalNode.textContent = `让 ${state.residents.length} 位居民抵达终点`;
    detailGoalNode.textContent = goalNode.textContent;
    detailBadgeNode.textContent = `${levelLabel(state.levelId)} · ${extra > 0 ? `新增 ${extra} 条规则` : '基础规则'}`;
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
    toggleNode.title = detailBadgeNode.textContent;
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
    // The conflict card already prints every reason with a ⚠ prefix; repeating
    // the same sentence as a plain status line looked like a duplicated bug.
    const levelAnnouncement = state.message === (isCampaignLevelId(state.levelId)
      ? `第 ${state.levelId} 关 · ${state.levelTitle}`
      : state.levelTitle);
    showToast(state.complete || stuck || blocked ? '' : state.message, state.messageSeq, levelAnnouncement);
    writesNode.textContent = String(state.writes);
    bestNode.textContent = `/ 最优 ${state.minWrites}`;
    el<HTMLElement>('#world-mobile-status').textContent =
      `改写 ${state.writes} / ${state.minWrites} · 抵达 ${settledArrivals.size} / ${state.residents.length}`;
    writesNode.classList.toggle('over-par', state.writes > state.minWrites);
    // Keep the raw joined line in #stuck: the playthrough reads its textContent
    // as the R07 assertion and screen readers announce it via the feedback card.
    // Players see the structured card instead — one resident per row, with the
    // "who / where" headline separated from the "what's missing / what to do"
    // detail. The old rendering was a 320px-width 11px run-on sentence that
    // clipped at the ellipsis in the screenshot.
    stuckNode.textContent = stuck ? `⋯ ${state.stuck.join('；')}` : '';
    renderStuckCard(stuck ? state.stuck : []);

    // Reasons already name the offending coordinates; the 3D scene highlights them.
    conflictNode.textContent = blocked ? `⚠ ${state.conflictReasons.join('；')}` : '';
    conflictNode.classList.toggle('active', blocked);

    const parts: string[] = [];
    if (state.previewAdded.length) parts.push(`新增 ${state.previewAdded.length} 个方块`);
    if (state.previewRemoved.length) parts.push(`移除 ${state.previewRemoved.length} 个方块`);
    if (state.hasChanges && state.ineffective.length) {
      const labels = state.ineffective
        .map((k) => { const [v, at] = k.split(':'); return `${v}(${at})`; })
        .join('、');
      parts.push(`${labels} 已开启，但其他视图尚未满足条件`);
    }
    const hintLine = hintSentence();
    hintNode.textContent = hintLine || (state.conflicts.length ? '检查标有 ! 的格子，调整后再改写' : parts.join(' · '));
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
      : stuck ? `卡关：${state.stuck.join('；')}` : '';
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
    undoNode.title = state.canUndoDraft ? '撤销最后一笔草稿' : state.hasChanges ? '还原当前草稿' : '撤销上一次世界改写';
    if (undoNode.disabled) undoNode.title = animating ? '改写完成后可撤销' : '还没有可撤销的操作';
    undoNode.setAttribute('aria-label', undoNode.disabled ? '撤销' : undoNode.title);
    draftClearNode.hidden = !state.hasChanges && !state.canUndoDraft;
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
    commitNode.classList.toggle('blocked', blocked);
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
      const parts = [dateKey === today ? '今日一题已完成' : `${pageName} 已完成`];
      if (dateKey === today) {
        if (mendedToday(save, dateKey)) parts.push('补签卡补上了昨天');
        parts.push(`连续 ${visibleStreak(save, dateKey)} 天`);
        parts.push(week.full ? '本周七题全部完成' : `本周还差 ${week.missing} 天`);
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
    const parText = par
      ? `✓ 最优解${hintsUsed === 0 ? ' · 无提示' : ''}`
      : `距最优 +${state.writes - state.minWrites}`;
    clearNextNode.textContent = nextText;
    // The moment after a clear is the only time a player is looking for "what
    // next", so ONE secondary action lives here and it is the most valuable
    // one available: today's page while it is still waiting, otherwise the next
    // of today's three practice pages, otherwise a second attempt while there
    // is still a mark to earn. Nothing is offered when there is nothing to gain.
    const dailyPending = !dailyCleared(save, today);
    const gain = state.writes - state.minWrites;
    const streakNow = visibleStreak(save, today);
    const dailyText = streakNow > 0
      ? `今日一题还没做 · 连续 ${streakNow} 天仍在延续`
      : '今日一题还没做 · 每天一张新图纸';
    const nextTrioTier = trio.next ? parseGeneratedLevelId(trio.next) : undefined;
    if (isCampaignLevelId(levelId) && dailyPending) {
      clearHookNode.dataset.kind = 'daily';
      clearHookNode.textContent = dailyText;
      clearHookNode.title = '打开今天的每日一题';
    } else if (isPracticeLevelId(levelId) && trio.next) {
      clearHookNode.dataset.kind = 'trio';
      clearHookNode.textContent = `今日三题 · 下一题 ${nextTrioTier?.kind === 'practice' ? TIERS[nextTrioTier.tier].label : ''}`;
      clearHookNode.title = '打开今日三题的下一页';
    } else if (isPracticeLevelId(levelId) && dailyPending) {
      clearHookNode.dataset.kind = 'daily';
      clearHookNode.textContent = dailyText;
      clearHookNode.title = '打开今天的每日一题';
    } else if (!isDailyLevelId(levelId) && (gain > 0 || hintsUsed > 0)) {
      clearHookNode.dataset.kind = 'retry';
      clearHookNode.textContent = gain > 0
        ? `重画这一关 · 省 ${gain} 步就是最优解`
        : '重画这一关 · 不用提示就是无提示最优';
      clearHookNode.title = '重新开始这一关';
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
    clearMiniNode.textContent = `${par ? '✓ 最优解' : `距最优 +${state.writes - state.minWrites}`} · ${state.writes} 次改写 · ${hintNote}`;
    clearParNode.textContent = parText;
    clearParNode.dataset.par = par ? 'best' : 'over';
    if (settledComplete) {
      // The compact tier has no room for the ledger, so its score line IS the
      // record. Keep each label short enough for the narrowest column.
      const cell = (label: string, value: string, tone?: string): HTMLElement => {
        const node = document.createElement('div');
        node.className = 'clear-metric-cell';
        if (tone) node.dataset.tone = tone;
        const k = document.createElement('span');
        k.textContent = label;
        const v = document.createElement('strong');
        v.textContent = value;
        node.append(k, v);
        return node;
      };
      clearSummaryNode.replaceChildren(
        cell('改写', `${state.writes} / ${state.minWrites}`, par ? 'best' : 'over'),
        cell('抵达', `${done}/${state.residents.length}`),
        cell('提示', hintsUsed === 0 ? '未用' : `${hintsUsed} 次`),
        cell('方块', String(state.voxels.length)),
      );
    } else {
      clearSummaryNode.textContent = '';
    }
    // A phone only shows the closing plate if the split hands it room, and the
    // split is measured from the sheet: re-run it when a level becomes solved,
    // and again when the next level takes that room back. `undefined` means the
    // first state after a load, so a reload onto a cleared page splits too.
    if (settledComplete !== lastSettled) {
      lastSettled = settledComplete;
      fitMobileSplit();
    }
    updateClearMode();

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
      state.conflictReasons, state.stuck, state.previewAdded, state.previewRemoved,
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
        : [conflictNode.textContent, hintNode.textContent, ...(stuckNode.textContent ? state?.stuck ?? [] : [])].filter(Boolean).join('\n');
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
  el<HTMLButtonElement>('#cam-reset').addEventListener('click', () => { audio.cue('menu'); send({ kind: 'camera', action: 'reset' }); });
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
      cloudReset: save.cloudReset,
      started: true,
      daily: save.daily,
      practice: save.practice,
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
        confirmProgressChange(button, '重开战役', '关卡成绩和当前草稿将清除。每日题、练习记录和设置会保留。', freshStart);
      } else freshStart();
    });
  }
  menuContinueNode.addEventListener('click', () => {
    audio.cue('menu');
    persistencePaused = false;
    save = { ...save, started: true };
    persist();
    const resume = openingMenu ? save.resume : undefined;
    setMenu(false);
    if (resume || save.levelId !== state?.levelId) {
      turnTo(save.levelId);
      send({ kind: 'level', id: save.levelId, resume });
    }
  });
  for (const [button, delta] of [[levelPrevNode, -1], [levelNextNode, 1]] as const) {
    button.addEventListener('click', () => {
      if (!state) return;
      const index = state.levelTabs.findIndex((tab) => tab.id === state?.levelId);
      const target = state.levelTabs[index + delta];
      if (!target) return;
      turnTo(target.id);
      send({ kind: 'level', id: target.id });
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
    audio.cue('menu');
    persistencePaused = false;
    save = { ...save, started: true };
    persist();
    setMenu(false);
    turnTo(target);
    send({ kind: 'level', id: target });
  });
  menuRandomNode.addEventListener('click', () => {
    const ids = levelIds();
    if (!ids.length) return;
    const target = ids[Math.floor(Math.random() * ids.length)]!;
    audio.cue('menu');
    persistencePaused = false;
    save = { ...save, started: true };
    persist();
    setMenu(false);
    turnTo(target);
    send({ kind: 'level', id: target });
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
      ...(platformAccountId ? { cloudReset: { accountId: platformAccountId, at } } : {}),
    };
    saveLocally();
    void pushCloud();
    setEnding(false);
    refreshMenu();
    send({ kind: 'level', id: '01' });
  }
  menuResetNode.addEventListener('click', () => {
    const scope = platformAccountId ? '本地和当前造化账号中' : '本地';
    confirmProgressChange(menuResetNode, '清除全部进度',
      `将清除${scope}的战役成绩、每日题进度和练习记录。此操作无法撤销，设置会保留。`, clearProgress);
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
        if (onButton && (!onPixel || !commitReady)) return;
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
  worldArea.addEventListener('pointerleave', () => {
    cancelHover();
    send({ kind: 'pickEnd' });
  });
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
    if ((e.target as HTMLElement).closest('button')) return;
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
      if (t) beginDrag(t.identifier, t.clientX, t.clientY, false);
    }
  }, { passive: true });
  worldArea.addEventListener('touchcancel', resetInteractionState, { passive: true });

  /** A new world must not inherit a half-finished gesture. */
  function resetInteractionState(): void {
    cancelHover();
    endDrag?.();
    activeTouches = 0;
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
    // The rule sheet is a POPOVER, not a full-height panel: it hugs its content
    // and only scrolls when a short viewport really cannot fit it. Anchor the
    // ceiling to the sidebar's own height (not the window) so a future stacked
    // layout cannot let the sheet escape its container.
    const ceiling = (detailNode.parentElement?.clientHeight ?? window.innerHeight)
      - 10 - dockNode.getBoundingClientRect().height - 12;
    detailNode.style.maxHeight = `${Math.max(120, Math.round(ceiling))}px`;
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
  // Refit the closing summary when the remaining space changes.
  let measureFrame = 0;
  const noteObserver = new ResizeObserver(() => {
    if (measureFrame) return;
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      updateClearMode();
      fitClearCard();
    });
  });
  noteObserver.observe(noteNode);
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
  if (challengeId) {
    openPage(challengeId);
    showToast('好友挑战 · 所有人从同一张图纸开始', Date.now());
  }
  // The engine starts in the authored palette; a returning player who left the
  // colour-vision switch on must not see one frame of the other one.
  applyCvd(save.cvd);
  send({ kind: 'palette', cvd: save.cvd });

  // Platform seam: this is where the game starts answering the adapter, and
  // where a pause that arrived before the UI existed is finally applied.
  bridge.apply = setPaused;
  if (bridge.paused) setPaused(true);
  renderAccount();
  void syncFromCloud();

  /** A tab being hidden or closed is the last chance to hand the cloud the
   *  write that is still sitting in the debounce window. */
  const flushCloud = (): void => {
    if (!cloudTimer) return;
    window.clearTimeout(cloudTimer);
    cloudTimer = 0;
    void pushCloud();
  };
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
    if (document.visibilityState === 'hidden') flushCloud();
    syncCalendar();
  };
  const onRuntimeError = (event: ErrorEvent): void => {
    log('warn', 'undrawn.runtime_error', { message: event.message, source: event.filename, line: event.lineno });
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    log('warn', 'undrawn.unhandled_rejection', { reason: String(event.reason).slice(0, 300) });
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', flushCloud);
  window.addEventListener('error', onRuntimeError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);

  return {
    dispose() {
      // The App may tear the UI down more than once during a hot reload.
      if (disposed) return;
      disposed = true;
      if (bridge.apply === setPaused) bridge.apply = null;
      flushCloud();
      window.clearTimeout(calendarTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flushCloud);
      window.removeEventListener('error', onRuntimeError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      endDrag?.();
      if (toastTimer) window.clearTimeout(toastTimer);
      if (transitionTimer) window.clearTimeout(transitionTimer);
      motionQuery.removeEventListener('change', syncMotion);
      audio.dispose();
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      if (measureFrame) cancelAnimationFrame(measureFrame);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointermove', onPaintMove);
      window.removeEventListener('pointerup', finishTap);
      window.removeEventListener('pointerup', endPaint);
      window.removeEventListener('pointercancel', endPaint);
      window.removeEventListener('blur', resetInteractionState);
      noteObserver.disconnect();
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

/** Engraved dial ticks. Major ticks land on the three world axes; the rest
 *  are fine graduations that only read at full size (hidden on narrow screens). */
const COMPASS_TICKS = Array.from({ length: 24 }, (_, i) => {
  const major = i % 6 === 0;
  return '<line class="compass-tick' + (major ? ' major' : '')
    + '" x1="50" y1="' + (major ? 6 : 8) + '" x2="50" y2="12"'
    + ' transform="rotate(' + i * 15 + ' 50 50)"></line>';
}).join('');

const TEMPLATE = `
  <div id="boot-loading" class="boot-loading" role="status" aria-live="polite">
    <div class="boot-loading-card">
      <div class="boot-loading-brand">UNDRAWN <span>未绘</span></div>
      <div class="boot-loading-line"><i></i></div>
      <div class="boot-loading-text">正在铺开图纸与光…</div>
    </div>
  </div>
  <div id="transition" class="transition" aria-hidden="true"></div>
  <div id="world-area" tabindex="-1" aria-label="三维世界视图">
    <div id="anim-status" class="anim-status" hidden><span class="anim-pulse"></span><span id="anim-text"></span></div>
    <div id="compass" class="compass" aria-label="相机方位罗盘">
      <div class="compass-head"><span class="compass-heading">视角方位</span><span class="compass-head-en">VIEW</span></div>
      <svg class="compass-svg" viewBox="0 0 100 100" aria-hidden="true">
        <defs>
          <pattern id="compass-hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="4" stroke="#344354" stroke-opacity="0.09" stroke-width="1.2"></line>
          </pattern>
        </defs>
        <circle class="compass-face" cx="50" cy="50" r="46"></circle>
        <circle class="compass-hatch" cx="50" cy="50" r="46" fill="url(#compass-hatch)"></circle>
        <circle class="compass-ring" cx="50" cy="50" r="43"></circle>
        <g class="compass-ticks">${COMPASS_TICKS}</g>
        <circle class="compass-dial" cx="50" cy="50" r="35"></circle>
        <circle class="compass-dial-inner" cx="50" cy="50" r="27"></circle>
        <g class="compass-rose" aria-hidden="true">
          <path d="M50 24 L52.2 46 L76 50 L52.2 54 L50 76 L47.8 54 L24 50 L47.8 46 Z"></path>
          <path class="compass-rose-inner" d="M50 38 L51.1 48 L62 50 L51.1 52 L50 62 L48.9 52 L38 50 L48.9 48 Z"></path>
        </g>
        <line id="compass-axis-x" class="compass-axis" x1="50" y1="50" x2="86" y2="66"></line>
        <line id="compass-axis-y" class="compass-axis" x1="50" y1="50" x2="50" y2="12"></line>
        <line id="compass-axis-z" class="compass-axis" x1="50" y1="50" x2="14" y2="66"></line>
        <circle class="compass-hub" cx="50" cy="50" r="4.2"></circle>
        <circle class="compass-hub-core" cx="50" cy="50" r="1.7"></circle>
        <text id="compass-label-x" class="compass-label" x="90" y="70">X</text>
        <text id="compass-label-y" class="compass-label" x="50" y="9">Y</text>
        <text id="compass-label-z" class="compass-label" x="10" y="70">Z</text>
      </svg>
      <div class="compass-foot"><span class="compass-dot"></span><span id="compass-view">俯视 T(x,z)</span></div>
    </div>
    <div id="pick-note" class="pick-note" hidden></div>
    <button id="world-expand" class="world-expand" type="button" aria-pressed="false"
      title="把 3D 视图展开到整屏，图纸暂时收起">展开 3D</button>
    <div id="world-mobile-status" aria-label="本局进度"></div>
    <div id="a11y-diagnosis" class="a11y-live" role="status" aria-live="polite"></div>
    <div id="message" class="toast" role="status" aria-live="polite"></div>
    <div id="ending" class="ending"></div>
    <div class="world-info">
      <div id="world-readout" class="world-readout"></div>
    </div>
  </div>
  <aside id="sidebar">
    <div class="sidebar-scroll">
      <div class="prelude">
        <div class="page-header">
          <div class="current-page"><span id="level-title"></span><span id="level-theme"></span></div>
          <div class="page-actions">
            <div class="level-prev-next" role="group" aria-label="相邻关卡">
              <button id="level-prev" type="button" title="上一关（[）" aria-keyshortcuts="[" aria-label="上一关">${glyph('left')}</button>
              <button id="level-next" type="button" title="下一关（]）" aria-keyshortcuts="]" aria-label="下一关">${glyph('right')}</button>
            </div>
            <button id="level-select" type="button" aria-haspopup="dialog">${glyph('grid')}选关</button>
            <button id="rule-toggle" type="button" aria-expanded="false" aria-controls="rule-detail">${glyph('book')}规则</button>
            <button id="menu-open" type="button" aria-haspopup="dialog" title="打开主菜单（M）" aria-keyshortcuts="M">${glyph('menu')}菜单</button>
          </div>
        </div>
        <div class="objective">
          <span id="rule-goal"></span>
            <button id="daily-open" type="button" title="每日一题">${glyph('calendar')}<span id="daily-open-label">今日一题</span></button>
            <button id="practice-next" type="button" hidden>同级练习</button>
        </div>
      </div>
      <div class="mobile-view-tabs" id="mobile-view-tabs" role="tablist" aria-label="选择图纸">
        <button type="button" role="tab" data-view="F" aria-selected="true">F · 主视</button>
        <button type="button" role="tab" data-view="T" aria-selected="false">T · 俯视</button>
        <button type="button" role="tab" data-view="S" aria-selected="false">S · 侧视</button>
      </div>
      <div id="views"></div>
      <div class="rail-note" id="rail-note" data-mode="rule">
        <div class="clear-card" id="clear-card">
          <div class="clear-head"><span class="clear-title">本关完成</span><span class="clear-tag clear-par" id="clear-par"></span></div>
          <div class="clear-summary" id="clear-summary"></div>
          <div class="clear-foot">
            <div class="clear-next" id="clear-next"></div>
            <button class="clear-hook" id="clear-hook" type="button" hidden></button>
            <button class="clear-share" id="clear-share" type="button" hidden>复制成绩</button>
          </div>
          <div class="clear-mini" id="clear-mini"></div>
        </div>
      </div>
    </div>
    <div class="dock">
      <div id="action-note">
        <div id="draft-tools" hidden><span id="draft-count">草稿</span></div>
        <div id="guide" class="action-guide" hidden></div>
        <div id="feedback" class="action-feedback" hidden>
          <div id="conflict" class="conflict"></div>
          <div id="hint" class="hint"></div>
          <div id="stuck" class="stuck"></div>
          <div id="stuck-card" class="stuck-card" aria-hidden="true"></div>
        </div>
        <button id="read-note" type="button" hidden popovertarget="full-note">全文</button>
        <div id="full-note" popover="auto" role="region" aria-label="完整说明" tabindex="0"></div>
      </div>
      <div class="controls">
        <button id="commit" class="primary" aria-keyshortcuts="Enter">${glyph('pen')}${glyph('warning')}<span>改写世界</span></button>
        <button id="next" hidden><span>下一关</span>${glyph('arrow')}</button>
        <button id="undo" aria-keyshortcuts="Control+Z Meta+Z">${glyph('undo')}撤销</button>
        <button id="hint-btn" aria-keyshortcuts="H" title="下一步该怎么改">${glyph('bulb')}<span>提示</span></button>
        <button id="more" type="button" popovertarget="board-tools" aria-controls="board-tools" aria-expanded="false" aria-label="更多操作" title="更多操作">${glyph('dots')}<span>更多</span></button>
      </div>
      <div id="board-tools" popover="auto" role="group" aria-label="更多操作">
        <button id="draft-clear" type="button" hidden>${glyph('erase')}清空草稿</button>
        <button id="cam-reset" type="button">${glyph('center')}复位视角</button>
        <button id="reset" type="button" aria-keyshortcuts="R">${glyph('reset')}重置本关<kbd aria-hidden="true">R</kbd></button>
      </div>
      <div class="status">
        <div class="status-row"><span>改写次数</span><span class="par-readout"><strong id="writes">0</strong><em id="best" class="best"></em></span></div>
        <div class="status-row"><span>居民抵达</span><span id="progress" class="resident-progress"></span></div>
      </div>
    </div>
    <div class="rule-detail" id="rule-detail" role="region" aria-label="世界的规则" hidden>
      <div class="rule-detail-head">
        <span>世界的规则 <em id="detail-badge"></em></span>
        <button id="rule-detail-close" type="button" aria-label="收起规则">收起 ×</button>
      </div>
      <div class="detail-formula"><span class="f-t">V(x,y,z) =</span> <span class="f-t">F(x,y) ∧</span> <span class="f-t">T(x,z) ∧</span> <span class="f-t">S(z,y)</span></div>
      <div class="detail-note">可改写方块需要三张图纸同时点亮对应格。关闭其中一格，这条线上的可改写方块就会消失。</div>
      <div class="detail-section">图例 · LEGEND</div>
      <div class="detail-legend">
        <span><i class="swatch sw-fixed"></i>固定平台 · 不受图纸影响</span>
        <span><i class="swatch sw-dynamic"></i>可改写 · 虚线格</span>
        <span><i class="swatch sw-locked"></i>锁定 · 带 × 不可改</span>
        <span><i class="swatch sw-resident"></i>居民 · 同色星纹为终点</span>
      </div>
      <div class="detail-section">本关 · LEVEL</div>
      <div class="detail-goal" id="detail-goal"></div>
      <div class="detail-facts" id="detail-facts"></div>
      <ul class="detail-points" id="detail-points"></ul>
      <details class="phase-detail" id="phase-detail" hidden>
        <summary>本关相位速查 · PHASE</summary>
        <div id="phase-detail-rows"></div>
        <div class="phase-note-inline">一次只亮一组 · 混开会撞出幽灵方块</div>
      </details>
      <details class="shortcut-detail" id="shortcut-detail">
        <summary>操作与快捷键 · CONTROLS</summary>
        <div><strong>鼠标</strong><span>左键拖动旋转，右键或中键拖动平移，滚轮缩放。</span></div>
        <div><strong>触控</strong><span>单指拖动旋转，双指拖动平移，双指捏合或张开缩放。</span></div>
        <div><strong>方块</strong><span>点击方块，查看它在三张图纸上对应的格子。再点一次取消固定。</span></div>
        <div><strong>图纸</strong><span>图纸标签获得焦点时，用左右键切换视图。在图纸内用方向键移动，空格切换格子。Enter 改写世界，Ctrl / ⌘ + Z 优先撤销草稿。</span></div>
        <div><strong>键盘</strong><span>方向键旋转视角 · + / − 缩放 · R 重置 · H 提示 · M 菜单 · [ / ] 切换关卡 · Esc 收起规则</span></div>
      </details>
      <div class="detail-foot">改写世界会让居民重新寻路；撤销 / 重置可回到之前的图纸。</div>
    </div>
  </aside>
  <div id="coach" class="coach" hidden>
    <div id="coach-ring" class="coach-ring" aria-hidden="true"></div>
    <div id="coach-tip" class="coach-tip" role="status">
      <span id="coach-step" class="coach-step"></span>
      <span id="coach-text"></span>
      <button id="coach-skip" class="coach-skip" type="button">不再提示</button>
    </div>
  </div>
  <div id="menu" class="menu" role="dialog" aria-modal="true" aria-label="UNDRAWN 主菜单" hidden>
    <div class="menu-card" data-page="home">
      <div class="menu-hero">
        <div class="menu-brand" id="menu-brand">UNDRAWN <span>未绘</span></div>
        <button id="menu-back" class="menu-back" type="button" hidden>主菜单</button>
        <button id="menu-levels" class="menu-close" type="button" aria-label="返回本局" title="返回本局"></button>
      </div>
      <div id="menu-home">
        <p id="menu-intro" class="menu-intro">点亮格子、改写世界，让居民走到终点。</p>
        <div class="menu-actions menu-actions-hero">
          <button id="menu-continue" class="menu-primary" type="button" hidden>${glyph('play')}继续<span id="menu-continue-label"></span></button>
          <button id="menu-start" class="menu-primary" type="button">${glyph('play')}<span>开始战役</span></button>
        </div>
        <nav class="menu-entries" aria-label="主菜单功能">
          <button id="menu-show-campaign" type="button" aria-controls="menu-campaign">${glyph('grid')}<span>战役选关</span><small id="menu-campaign-summary"></small></button>
          <button id="menu-show-daily" type="button" aria-controls="menu-daily-panel">${glyph('calendar')}<span>每日一题与练习</span><small id="menu-daily-summary"></small></button>
          <button id="menu-show-settings" type="button" aria-controls="menu-settings-panel">${glyph('settings')}<span>设置</span></button>
        </nav>
      </div>
      <section class="menu-journey" id="menu-campaign" aria-labelledby="menu-campaign-heading" hidden>
        <h2 class="menu-section-title" id="menu-campaign-heading" tabindex="-1">战役选关</h2>
        <div id="menu-stats" class="menu-stats"></div>
        <div id="menu-level-list" class="menu-level-list" aria-label="战役关卡"></div>
        <div class="menu-actions journey-actions">
          <button id="menu-mastery" type="button">掌握度挑战</button>
          <button id="menu-random" type="button">随机重绘</button>
          <button id="menu-ending" type="button" hidden>查看结局</button>
          <button id="menu-restart" type="button" aria-haspopup="dialog" hidden>重开战役…</button>
        </div>
      </section>
      <section class="menu-daily" id="menu-daily-panel" aria-labelledby="menu-daily-heading" hidden>
        <h2 class="menu-section-title" id="menu-daily-heading" tabindex="-1">每日一题与练习</h2>
        <div id="menu-daily-label" class="menu-daily-date"></div>
        <div id="menu-daily-status" class="menu-daily-status"></div>
        <button id="menu-daily" class="menu-daily-go" type="button">开始今日一题</button>
        <div id="menu-week" class="menu-week" role="group" aria-label="本周每日一题，可点击日期重玩"></div>
        <div id="menu-week-summary" class="menu-week-summary"></div>
        <div class="menu-practice">
          <span id="menu-practice-label" class="menu-practice-label">今日三题</span>
          <button id="menu-practice-easy" type="button">入门</button>
          <button id="menu-practice-medium" type="button">进阶</button>
          <button id="menu-practice-hard" type="button">烧脑</button>
        </div>
        <details class="menu-archive" id="menu-archive">
          <summary>往期每日题 <span>最近 14 天</span></summary>
          <div id="menu-archive-list" class="menu-archive-list"></div>
        </details>
      </section>
      <section class="menu-settings-panel" id="menu-settings-panel" aria-labelledby="menu-settings-heading" hidden>
        <h2 class="menu-section-title" id="menu-settings-heading" tabindex="-1">设置</h2>
        <div class="menu-settings">
          <label><input id="menu-sound" type="checkbox" checked><span>音效<small>按钮与反馈声</small></span></label>
          <label title="放大正文与操作文字，保持布局可滚动"><input id="menu-text-size" type="checkbox"><span>大字模式<small>更宽松的阅读尺度</small></span></label>
          <label title="色觉辅助：为不同动物的披肩、目标和图纸换用对红绿色弱友好的色板"><input id="menu-cvd" type="checkbox"><span>色觉辅助<small>形状与颜色双重提示</small></span></label>
        </div>
        <div class="menu-account" id="menu-account">
          <span id="menu-user" class="menu-user"></span>
          <span id="menu-cloud" class="menu-cloud" role="status" aria-live="polite">本地存档</span>
        </div>
        <button id="menu-reset" class="menu-reset" type="button" aria-haspopup="dialog">清除存档…</button>
      </section>
    </div>
  </div>
  <dialog id="progress-dialog" class="progress-dialog" aria-labelledby="progress-title" aria-describedby="progress-description">
    <h2 id="progress-title"></h2>
    <p id="progress-description"></p>
    <div class="progress-actions">
      <button id="progress-cancel" type="button" autofocus>取消</button>
      <button id="progress-confirm" type="button"></button>
    </div>
  </dialog>
  <div id="ending-screen" class="ending-screen" role="dialog" aria-modal="true" aria-label="UNDRAWN 结局" hidden>
    <div class="ending-card">
      <div class="ending-kicker">ALL WORLDS DRAWN</div>
      <div class="ending-title">未绘，仍在继续</div>
      <div class="ending-body"><span id="ending-pages">25</span> 张图纸都曾被擦去又重新落笔。世界没有最终形状，只有你决定让它出现的那一刻。</div>
      <div id="ending-stats" class="ending-stats"></div>
      <div class="ending-actions">
        <button id="ending-close" class="menu-primary" type="button">回到世界</button>
        <button id="ending-replay" type="button">从头再画</button>
      </div>
    </div>
  </div>
  <div id="pause-veil" class="pause-veil" role="status" aria-live="polite" hidden>
    <div class="pause-card"><b>已暂停</b><span>回到游戏后自动继续</span></div>
  </div>
`;

const CSS = `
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
.undrawn-ui .coach-skip { flex: 0 0 auto; margin-left: 2px; padding: 0; background: none; border: 0; font: inherit; font-size: calc(11px * var(--u-font-scale, 1)); color: #D8B17B; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; pointer-events: auto; }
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
.undrawn-ui .menu-actions button:hover:not(:disabled), .undrawn-ui .ending-actions button:hover, .undrawn-ui .menu-level:hover { border-color: var(--u-amber); background: #D8B17B1f; }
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
/* One quiet line under the settings: who is playing, and where the save lives.
   It is the only place the platform account and the cloud state are named, so
   a player can tell a synced save from a local one without opening anything. */
.undrawn-ui .menu-account { display: flex; align-items: baseline; gap: 12px; margin-top: 8px; font-size: calc(11px * var(--u-font-scale, 1)); line-height: 1.4; color: var(--u-faint); }
.undrawn-ui .menu-user { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.undrawn-ui .menu-cloud { margin-left: auto; text-align: right; text-wrap: pretty; }
.undrawn-ui .menu-cloud[data-state="failed"] { color: var(--u-brown); }
/* Platform pause. It has to be impossible to miss AND impossible to click
   through: the world behind it is frozen, so every control is covered. */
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
.undrawn-ui .menu-settings { display: grid; gap: 0; margin: 0; padding: 0; border: 0; }
.undrawn-ui .menu-settings label {
  display: flex; flex-direction: row-reverse; justify-content: space-between; gap: 10px; align-items: center;
  min-height: 47px; padding: 8px 0; border-bottom: 1px solid #34435424; font-size: calc(13px * var(--u-font-scale, 1));
}
.undrawn-ui .menu-settings label span { display: grid; gap: 3px; font-weight: 600; color: var(--u-ink); }
.undrawn-ui .menu-settings label small { font-size: calc(11px * var(--u-font-scale, 1)); font-weight: 400; color: var(--u-muted); }
.undrawn-ui .menu-settings input { width: 17px; height: 17px; accent-color: var(--u-deep); }
.undrawn-ui .menu-account { margin-top: 12px; }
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
@media (max-width: 560px), (max-width: 1100px) and (max-height: 560px) {
  .undrawn-ui .mobile-view-tabs { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; margin: 0 0 8px; }
  .undrawn-ui .mobile-view-tabs button { min-height: 44px; border: 1px solid #34435433; border-radius: 4px; background: #FFFFFFb8; color: var(--u-muted); font-size: calc(12px * var(--u-font-scale, 1)); cursor: pointer; }
  .undrawn-ui .mobile-view-tabs button.active { border-color: var(--u-amber); background: #D8B17B26; color: var(--u-brown); font-weight: 700; }
  .undrawn-ui #views { grid-template-columns: minmax(0, 1fr) !important; justify-content: stretch !important; overflow-x: auto; }
  .undrawn-ui .view-panel { grid-row: 1 !important; width: max-content; margin: 0 auto; }
  .undrawn-ui .pixel-grid { gap: 2px; }
  .undrawn-ui .view-head { display: none; }
  .undrawn-ui .view-panel { padding: 4px 6px 6px; }
  .undrawn-ui .pixel-grid { padding: 4px; }
  .undrawn-ui .mobile-view-tabs { margin-bottom: 4px; flex: none; }
  .undrawn-ui #views { margin-top: 6px; margin-bottom: 2px; }
}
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
  .undrawn-ui[data-board="wide"] { grid-template-columns: minmax(0,1fr) clamp(455px,40vw,680px); }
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
.undrawn-ui[data-mobile-focus="true"] .objective { display: none; }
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
