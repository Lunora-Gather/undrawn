import { glyph } from './controls.ts';
import { titleMark } from './title-page.ts';

/** Engraved dial ticks. Major ticks land on the three world axes; the rest
 *  are fine graduations that only read at full size (hidden on narrow screens). */
const COMPASS_TICKS = Array.from({ length: 24 }, (_, i) => {
  const major = i % 6 === 0;
  return '<line class="compass-tick' + (major ? ' major' : '')
    + '" x1="50" y1="' + (major ? 6 : 8) + '" x2="50" y2="12"'
    + ' transform="rotate(' + i * 15 + ' 50 50)"></line>';
}).join('');

export const TEMPLATE = `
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
    <button id="compass" class="compass" type="button" aria-label="复位视角" title="复位视角">
      <svg class="compass-svg" viewBox="0 0 100 100" aria-hidden="true">
        <circle class="compass-face" cx="50" cy="50" r="49"></circle>
        <circle class="compass-ring" cx="50" cy="50" r="43"></circle>
        <g class="compass-ticks">${COMPASS_TICKS}</g>
        <circle class="compass-dial" cx="50" cy="50" r="31"></circle>
        <line id="compass-axis-x" class="compass-axis" x1="50" y1="50" x2="86" y2="66"></line>
        <line id="compass-axis-y" class="compass-axis" x1="50" y1="50" x2="50" y2="12"></line>
        <line id="compass-axis-z" class="compass-axis" x1="50" y1="50" x2="14" y2="66"></line>
        <circle class="compass-hub" cx="50" cy="50" r="4.2"></circle>
        <circle class="compass-hub-core" cx="50" cy="50" r="1.7"></circle>
        <text id="compass-label-x" class="compass-label" x="90" y="70">X</text>
        <text id="compass-label-y" class="compass-label" x="50" y="9">Y</text>
        <text id="compass-label-z" class="compass-label" x="10" y="70">Z</text>
      </svg>
      <span class="compass-foot"><span id="compass-view">俯视 T</span><span class="compass-reset">${glyph('reset')}复位</span></span>
    </button>
    <div id="pick-note" class="pick-note" hidden></div>
    <button id="world-expand" class="world-expand" type="button" aria-pressed="false"
      title="把 3D 视图展开到整屏，图纸暂时收起">展开 3D</button>
    <div id="world-mobile-status" aria-label="本局进度"></div>
    <div id="a11y-diagnosis" class="a11y-live" role="status" aria-live="polite"></div>
    <div id="message" class="toast" role="status" aria-live="polite"></div>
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
          <button id="sheet-mode" type="button" aria-controls="views" hidden>放大编辑</button>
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
          <div class="clear-head"><span class="clear-title">${glyph('solved')}本关完成</span><span class="clear-tag clear-par" id="clear-par"></span></div>
          <div class="clear-summary" id="clear-summary"><span id="clear-mini"></span></div>
          <div id="ending" class="ending"></div>
          <div class="clear-foot">
            <div class="clear-next" id="clear-next"></div>
            <button class="clear-hook" id="clear-hook" type="button" hidden></button>
            <button class="clear-share" id="clear-share" type="button" hidden>复制成绩</button>
          </div>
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
        <button id="locate-note" type="button" hidden></button>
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
        <button id="rule-detail-close" type="button" aria-label="收起规则，返回图纸">${glyph('left')}返回图纸</button>
        <span id="detail-badge"></span>
      </div>
      <h2 class="detail-goal" id="detail-goal"></h2>
      <div class="detail-facts" id="detail-facts"></div>
      <ul class="detail-points" id="detail-points"></ul>
      <details class="phase-detail" id="phase-detail" hidden>
        <summary>本关相位速查</summary>
        <div id="phase-detail-rows"></div>
        <div class="phase-note-inline">每次点亮一组。混用不同组的格子可能会在保护区生成方块。</div>
      </details>

      <section aria-labelledby="example-name" class="rule-example">
        <h3 id="example-name">方块怎样出现？</h3>
        <p>同一位置在三张图里都亮起，才会生成方块。试着开关下面的格子，不会改变本局。</p>
        <div class="demo-row" role="group" aria-label="试一试三张图纸的交点">
          <button type="button" data-demo="F" aria-pressed="true"><i>${glyph('check')}</i>主视图</button>
          <button type="button" data-demo="T" aria-pressed="true"><i>${glyph('check')}</i>俯视图</button>
          <button type="button" data-demo="S" aria-pressed="true"><i>${glyph('check')}</i>侧视图</button>
          ${glyph('arrow')}
          <output id="demo-result" aria-live="polite" aria-atomic="true">
            <svg viewBox="0 0 32 32" aria-hidden="true">
              <path fill="#90D3CF" d="M2 8 16 1 30 8 16 15Z"/>
              <path fill="#45A5A2" d="M2 8 16 15V31L2 24Z"/>
              <path fill="#266B76" d="M30 8 16 15V31L30 24Z"/>
              <path class="demo-gap" d="M2 8 16 1 30 8V24L16 31 2 24Z M2 8 16 15 30 8 M16 15V31"/>
            </svg>
            <span>有方块</span>
          </output>
        </div>
        <div class="detail-formula"><span>V(x,y,z) =</span> <span>F(x,y) ∧</span> <span>T(x,z) ∧</span> <span>S(z,y)</span></div>
      </section>

      <h3>图纸和棋盘</h3>
      <div class="detail-legend">
        <span><i class="swatch sw-fixed"></i>固定平台，始终存在</span>
        <span><i class="swatch sw-dynamic"></i>虚线格，可以开关</span>
        <span><i class="swatch sw-locked"></i>斜纹格，无法点亮</span>
        <span><i class="swatch sw-resident"></i>同色星标，居民的终点</span>
      </div>
      <p class="detail-foot">图纸只预览变化。点「改写世界」，居民才会沿着新路前进。</p>
      <details class="shortcut-detail" id="shortcut-detail">
        <summary>操作与快捷键</summary>
        <div><strong>鼠标</strong><span>左键拖动旋转，右键或中键拖动平移，滚轮缩放。点右上角罗盘复位视角。</span></div>
        <div><strong>触控</strong><span>单指拖动旋转，双指拖动平移，双指捏合或张开缩放。</span></div>
        <div><strong>方块</strong><span>点击方块，查看它在三张图纸上对应的格子。再点一次取消固定。</span></div>
        <div><strong>图纸</strong><span>在图纸标签上用方向键切换视图。在图纸内用方向键移动，空格切换格子。Enter 改写世界，Ctrl / ⌘ + Z 优先撤销草稿。</span></div>
        <div><strong>键盘</strong><span>方向键旋转视角 · + / − 缩放 · R 重置 · H 提示 · M 菜单 · [ / ] 切换关卡 · Esc 收起规则</span></div>
      </details>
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
        <div class="menu-brand" id="menu-brand">${titleMark}UNDRAWN <span>未绘</span></div>
        <button id="menu-back" class="menu-back" type="button" hidden>主菜单</button>
        <button id="menu-levels" class="menu-close" type="button" aria-label="返回本局" title="返回本局"></button>
      </div>
      <div id="menu-home">
        <p id="menu-intro" class="menu-intro">在三张图纸间，为小动物铺一条路。</p>
        <div class="menu-actions menu-actions-hero">
          <button id="menu-continue" class="menu-primary" type="button" hidden>${glyph('play')}<span id="menu-continue-verb">继续</span><span id="menu-continue-label"></span></button>
          <button id="menu-start" class="menu-primary" type="button">${glyph('play')}<span>开始旅程</span></button>
        </div>
        <nav class="menu-entries" aria-label="主菜单功能">
          <button id="menu-show-campaign" type="button" aria-controls="menu-campaign">${glyph('grid')}<span>旅程选关</span><small id="menu-campaign-summary"></small></button>
          <button id="menu-show-daily" type="button" aria-controls="menu-daily-panel">${glyph('calendar')}<span>每日一题与练习</span><small id="menu-daily-summary"></small></button>
          <button id="menu-show-settings" type="button" aria-controls="menu-settings-panel">${glyph('settings')}<span>设置</span><small id="save-warning" hidden>无法自动保存</small></button>
        </nav>
      </div>
      <section class="menu-journey" id="menu-campaign" aria-labelledby="menu-campaign-heading" hidden>
        <h2 class="menu-section-title" id="menu-campaign-heading" tabindex="-1">旅程选关</h2>
        <div id="menu-stats" class="menu-stats"></div>
        <div id="menu-level-list" class="menu-level-list" aria-label="旅程关卡"></div>
        <div class="menu-actions journey-actions">
          <button id="menu-mastery" type="button">掌握度挑战</button>
          <button id="menu-random" type="button">随机重绘</button>
          <button id="menu-ending" type="button" hidden>查看结局</button>
          <button id="menu-restart" type="button" aria-haspopup="dialog" hidden>重开旅程…</button>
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
        <details class="menu-archive" id="menu-pending" hidden>
          <summary>继续未完成的题 <span id="pending-count"></span></summary>
          <div class="menu-archive-list" id="pending-list"></div>
        </details>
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
        <div class="save-tools">
          <strong>本地存档</strong>
          <p id="save-status" role="status"></p>
          <div class="save-actions">
            <button id="save-export" type="button">导出备份</button>
            <button id="save-import" type="button" aria-haspopup="dialog">导入备份</button>
            <input id="backup-file" type="file" accept=".json,application/json" hidden>
          </div>
          <p id="backup-notice" role="status" hidden></p>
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
