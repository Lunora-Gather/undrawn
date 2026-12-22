/** Static loading presentation. Only the engine controls readiness and retry. */
import type { DevKitAppOptions } from '@forgeax/engine/devkit/plugin-build';
import { definePack, definePackageId } from '@forgeax/engine/pack/source';
import type { Plugin } from '@forgeax/engine/plugin';
import { ok } from '@forgeax/engine/types';
import { titleMark } from './title-page.ts';

export const startup: Plugin.Object<DevKitAppOptions> = {
  name: 'undrawn/startup',
  provide: ['devkitAppOptions'],
  apply(ctx, config) { ctx.provide('devkitAppOptions', config); },
};

const options = {
  loadingLabels: {
    lang: 'zh-CN',
    phases: {
      'engine-code': '正在加载游戏',
      workers: '正在启动渲染',
      downloads: '正在下载资源',
      assets: '正在整理图纸',
      pipelines: '正在准备光影',
      scene: '正在搭建棋盘',
      'first-frame': '正在绘制第一帧',
    },
    loading: '载入中', elapsed: '{seconds} 秒', reload: '重新加载',
    slow: '加载时间较长，可以继续等待或重新加载。',
  },
  startupUi: {
    failure: {
      html: `<main class="intermission" lang="zh-CN">
        <p class="book-title">未绘 · UNDRAWN</p>
        <h1>游戏暂时无法运行</h1>
        <p role="status">请检查网络连接后重新加载。如果问题仍然存在，请使用支持 WebGPU 的新版浏览器。</p>
        <button type="button">重新加载</button>
        <details><summary>查看错误详情</summary><pre></pre></details>
      </main>`,
      css: `
        #forgeax-fatal {
          background: radial-gradient(ellipse at 50% 28%, #344963, #192943 62%, #121e34);
          text-align: left; place-items: safe center; color: #e4edf6;
        }
        #forgeax-fatal .intermission {
          box-sizing: border-box; width: min(498px, 100vw); min-width: 0; padding: 24px;
        }
        #forgeax-fatal .book-title { color: #f1cf91; font: 600 15px Georgia, serif; letter-spacing: .18em; }
        #forgeax-fatal h1 { color: #fff9ec; font: 600 24px/1.45 system-ui, sans-serif; margin: 18px 0 8px; }
        #forgeax-fatal button {
          min-height: 44px; border-radius: 7px; border: 0; padding: 8px 20px;
          color: #192943; background: #f1cf91; font: inherit; font-weight: 600; cursor: pointer;
        }
        #forgeax-fatal summary { margin-top: 16px; padding: 12px 0; font-size: 13px; cursor: pointer; }
        #forgeax-fatal pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; margin: 0; }
      `,
      script: `
        const action = screen.root.querySelector('button');
        const info = screen.root.querySelector('pre');
        const status = screen.root.querySelector('[role="status"]');
        const advice = status.textContent;
        screen.subscribe(state => {
          info.textContent = [state.message, state.diagnostics].filter(Boolean).join('\\n');
          action.disabled = state.recovery === 'retrying';
          status.textContent = action.disabled ? '正在尝试恢复，请稍候…' : advice;
        });
        const retry = () => screen.reload();
        action.addEventListener('click', retry);
        return () => action.removeEventListener('click', retry);
      `,
    },
    loading: {
      html: `<main class="book-cover">
        <svg viewBox="0 0 210 116" width="210" height="116" aria-hidden="true">
          <g fill="none" stroke="#c3d9ef" stroke-opacity=".36" stroke-dasharray="3 5">
            <path d="M5 66 105 16 205 66 105 116Z M5 16 205 116 M5 116 205 16 M105 10V116"/>
          </g>
          <g fill="#f8d896"><path d="M105 0q0 14 13 14-13 0-13 14 0-14-13-14 13 0 13-14"/>
            <circle cx="35" cy="39" r="1.7"/><circle cx="177" cy="86" r="1.7"/></g>
          <g transform="translate(27 65)">
            <path fill="#fbf6e8" d="m0 0 24-12 24 12-24 12Z"/>
            <path fill="#c2d0d9" d="m0 0 24 12v21l-24-12Z"/><path fill="#93a7bb" d="M24 12 48 0v21L24 33Z"/>
          </g>
          <g transform="translate(81 38)" class="ink-bridge" fill="#65c3ba" stroke="#9be6db" stroke-linejoin="round">
            <path d="m0 0 24-12 24 12-24 12Z"/>
            <path fill="#33888e" d="m0 0 24 12v21l-24-12Z"/><path fill="#226573" d="M24 12 48 0v21L24 33Z"/>
          </g>
          <g transform="translate(135 65)">
            <path fill="#fbf6e8" d="m0 0 24-12 24 12-24 12Z"/>
            <path fill="#c2d0d9" d="m0 0 24 12v21l-24-12Z"/><path fill="#93a7bb" d="M24 12 48 0v21L24 33Z"/>
            <ellipse fill="#d4963f" cx="24" cy="0" rx="12" ry="6"/>
            <path fill="#fff8ea" d="M24-5 26-1 34 0 26 1 24 5 22 1 14 0 22-1Z"/>
          </g>
        </svg>
        <h1 aria-label="未绘 UNDRAWN">${titleMark}<span>UNDRAWN</span></h1>
        <p class="cover-guide">点亮三张图纸的交点，帮小动物搭桥。</p>
        <div class="ink-track" role="progressbar" aria-label="游戏加载进度" aria-valuemin="0" aria-valuemax="100"><i></i></div>
        <div class="cover-status"><span></span><b>0%</b></div>
        <div class="slow-load" hidden><p>首次加载可能较慢，可以继续等待。</p><button type="button">重新加载</button></div>
      </main>`,
      css: `
        #forgeax-loading {
          display: grid; place-items: safe center; overflow: auto; padding: 22px;
          background: radial-gradient(ellipse at 50% 28%, #344963, #192943 62%, #121e34);
          color: #fff9ec; font: 15px/1.5 system-ui, sans-serif; text-align: center;
        }
        #forgeax-loading .book-cover { width: min(360px, 100%); min-width: 0; }
        #forgeax-loading svg { width: min(195px, 60%); height: auto; }
        #forgeax-loading h1 { margin: 14px 0 0; font: 600 33px/1.4 Georgia, serif; letter-spacing: .12em; }
        #forgeax-loading h1 .title-mark { display: block; width: 108px; margin: 0 auto 8px; }
        #forgeax-loading h1 .title-mark path:last-child { fill: #f1cf91; }
        #forgeax-loading h1 span { display: block; color: #f1cf91; font-size: 16px; letter-spacing: .32em; margin-top: 4px; }
        #forgeax-loading p { font-size: 14px; color: #e4edf6; margin: 20px 0; }
        #forgeax-loading .ink-track { background: #ffffff29; height: 5px; margin-top: 38px; border-radius: 3px; overflow: hidden; }
        #forgeax-loading .ink-track i { display: block; width: 0; height: 100%; background: #8cd3cb; }
        #forgeax-loading .cover-status { display: flex; justify-content: space-between; color: #e2ebf5; font-size: 13px; margin-top: 10px; }
        #forgeax-loading b { color: #fff9ec; font-variant-numeric: tabular-nums; }
        #forgeax-loading button { min-height: 44px; border-radius: 8px; padding: 0 17px; color: inherit; font: inherit; border: 1px solid #d5e4fa66; background: #ffffff12; cursor: pointer; }
        @media (prefers-reduced-motion: no-preference) {
          #forgeax-loading .ink-bridge { animation: ud-pencil 2.8s ease-in-out infinite alternate; }
          #forgeax-loading .ink-track i { transition: width .18s ease-out; }
          @keyframes ud-pencil { from { opacity: .35; } to { opacity: 1; } }
        }
        @media (max-height: 480px) {
          #forgeax-loading svg { width: 118px; }
          #forgeax-loading h1 .title-mark { width: 86px; }
          #forgeax-loading .ink-track { margin-top: 14px; }
          #forgeax-loading p, #forgeax-loading h1 { margin: 8px 0; }
        }
      `,
      script: `
        const select = selector => screen.root.querySelector(selector);
        const bar = select('.ink-track');
        const fill = select('.ink-track i');
        const label = select('.cover-status span');
        const count = select('.cover-status b');
        const slow = select('.slow-load');
        const retry = select('button');
        const reload = () => screen.reload();
        retry.addEventListener('click', reload);
        screen.subscribe(({progress, slow: delayed}) => {
          label.textContent = progress.activity;
          count.textContent = progress.percent + '%';
          bar.setAttribute('aria-valuenow', String(progress.percent));
          fill.style.width = progress.percent + '%';
          slow.hidden = !delayed;
        });
        return () => retry.removeEventListener('click', reload);
      `,
    },
  },
} satisfies DevKitAppOptions;

export default definePack({
  schemaVersion: '2.0.0', plugins: true,
  packageId: definePackageId('019fb7ce-5600-7000-8000-000000000002'),
  build: () => ok({
    'plugin/startup': {
      kind: 'plugin',
      module: { specifier: './startup.pack.ts', export: 'startup' },
      config: options,
    },
  }),
});
