import type {
  BrowserRendererDescriptor,
  BrowserResolveAction,
  BrowserResourceEnvelope,
  BrowserResourceSection,
} from '@openagentinternet/agent-browser-host-contract';
import { renderPinInspectorHtml, renderProtocolPinHtml } from '@openagentinternet/agent-browser-renderers';

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char] ?? char);
}

export function safeRendererUrl(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text.charAt(0) === '/' && text.slice(0, 2) !== '//') return text;
  try {
    const parsed = new URL(text);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

export function safeResourceUrl(value: unknown): string {
  return safeRendererUrl(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isMetaAppUri(value: unknown): boolean {
  return /^metaapp:\/\//i.test(text(value));
}

function sectionItemTitle(item: Record<string, unknown>): string {
  return text(item.title) || text(item.displayName) || text(item.name) || text(item.id) || 'Untitled';
}

function sectionItemDescription(item: Record<string, unknown>): string {
  return text(item.description) || text(item.summary) || text(item.bio);
}

function actionPayloadAttribute(action: BrowserResolveAction): string {
  if (!action.payload || typeof action.payload !== 'object') return '';
  try {
    return ` data-browser-action-payload="${escapeHtml(JSON.stringify(action.payload))}"`;
  } catch {
    return '';
  }
}

function renderActions(actions: readonly BrowserResolveAction[]): string {
  if (actions.length === 0) return '';
  return `<div class="browser-action-row">${actions.map((action) => (
    `<button type="button" data-browser-action="${escapeHtml(action.kind)}" data-browser-action-id="${escapeHtml(action.id)}"${actionPayloadAttribute(action)}${action.enabled === false ? ' disabled' : ''}>${escapeHtml(action.label)}</button>`
  )).join('')}</div>`;
}

function renderHostAction(resource: BrowserResourceEnvelope): string {
  const primary = resource.actions.find((action) => action.enabled !== false);
  return `<section class="browser-empty-state browser-host-action">
    <h2>${escapeHtml(resource.title || 'Action required')}</h2>
    ${primary ? renderActions([primary]) : '<p>No host action is available.</p>'}
  </section>`;
}

function renderSection(section: BrowserResourceSection): string {
  return `<section class="browser-resource-section" data-browser-section="${escapeHtml(section.kind)}">
    <h3>${escapeHtml(section.title)}</h3>
    <div class="browser-resource-list">
      ${section.items.map((item) => `<article class="browser-resource-list-item">
        <strong>${escapeHtml(sectionItemTitle(item))}</strong>
        ${sectionItemDescription(item) ? `<p>${escapeHtml(sectionItemDescription(item))}</p>` : ''}
      </article>`).join('')}
    </div>
  </section>`;
}

export function renderBotPageHtml(resource: BrowserResourceEnvelope): string {
  const templateId = resource.renderer.templateId === 'compact-list' ? 'compact-list' : 'document';
  const avatarUrl = safeResourceUrl(resource.owner?.avatar);
  return `<article class="browser-bot-page browser-bot-template-${escapeHtml(templateId)}">
    <header class="browser-bot-hero">
      ${avatarUrl ? `<img class="browser-bot-avatar" src="${escapeHtml(avatarUrl)}" alt="">` : '<span class="browser-bot-avatar browser-avatar-fallback">B</span>'}
      <div>
        <h2>${escapeHtml(resource.title)}</h2>
        ${resource.owner?.globalMetaId ? `<p>${escapeHtml(resource.owner.globalMetaId)}</p>` : ''}
      </div>
    </header>
    ${renderActions(resource.actions)}
    <div class="browser-resource-sections">
      ${resource.sections.map(renderSection).join('')}
    </div>
  </article>`;
}

// Origin-aware sandbox decision for the MetaApp html frame, mirroring the
// client-side htmlFrameSandbox() in the Browser client script: opaque-origin
// frames lose localStorage/IndexedDB on reload and get tainted canvases, so a
// frame served from its own real origin (different from the Browser page
// origin) keeps allow-same-origin — it still cannot script the page or call
// its same-origin API. Frames that resolve to the page origin stay opaque.
const HTML_FRAME_OPAQUE_SANDBOX = 'allow-scripts allow-downloads';
const HTML_FRAME_CROSS_ORIGIN_SANDBOX = 'allow-scripts allow-same-origin allow-downloads';

export function htmlFrameSandboxAttributeValue(frameUrl: string, pageOrigin?: string): string {
  const origin = text(pageOrigin);
  if (!origin) return HTML_FRAME_OPAQUE_SANDBOX;
  try {
    const parsed = new URL(frameUrl, origin);
    // Non-http(s) schemes resolve to the origin "null"; they never earn
    // allow-same-origin.
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return HTML_FRAME_OPAQUE_SANDBOX;
    }
    return parsed.origin === origin
      ? HTML_FRAME_OPAQUE_SANDBOX
      : HTML_FRAME_CROSS_ORIGIN_SANDBOX;
  } catch {
    return HTML_FRAME_OPAQUE_SANDBOX;
  }
}

function renderUrlRenderer(
  renderer: BrowserRendererDescriptor,
  className: string,
  tag: 'iframe' | 'img' | 'video',
  pageOrigin?: string,
  allowAutoplay = false,
): string {
  const url = safeResourceUrl(renderer.url);
  if (!url) {
    return '<section class="browser-empty-state"><h2>Renderer URL blocked</h2></section>';
  }
  if (tag === 'iframe' && className === 'browser-html-frame') {
    const autoplay = allowAutoplay ? ' allow="autoplay"' : '';
    return `<iframe class="${className}" sandbox="${htmlFrameSandboxAttributeValue(url, pageOrigin)}" src="${escapeHtml(url)}" title="MetaApp preview"${autoplay}></iframe>`;
  }
  if (tag === 'iframe' && className === 'browser-pdf') {
    // Do not set a sandbox attribute here: per the HTML spec any sandbox
    // attribute unconditionally sets WebSandboxFlags::kPlugins (no
    // allow-plugins token exists), which causes Chromium's built-in PDF viewer
    // to abort with ERR_BLOCKED_BY_CLIENT even with allow-scripts and
    // allow-same-origin.
    return `<iframe class="${className}" src="${escapeHtml(url)}" title="Document preview"></iframe>`;
  }
  if (tag === 'iframe') {
    return `<iframe class="${className}" src="${escapeHtml(url)}" title="Document preview"></iframe>`;
  }
  if (tag === 'img') {
    return `<img class="${className}" src="${escapeHtml(url)}" alt="">`;
  }
  return `<video class="${className}" src="${escapeHtml(url)}" controls></video>`;
}

// Media renderers for metafile video/audio. They emit a centered container with
// a placeholder slot that the client enhances into a real player (the video
// slot supports the MetaID chunked-video manifest scheme, same as pin pages).
const MEDIA_STAGE_STYLE = `<style>
  .browser-media-stage { display: grid; place-items: center; gap: 12px; padding: 28px 18px; }
  .browser-media-stage .browser-pin-media-preview { width: min(100%, 720px); max-width: 100%; min-height: 120px; border-radius: 12px; }
  .browser-media-stage .browser-pin-media-preview-video { min-height: 240px; background: #141c29; color: #b7c4d6; }
  .browser-media-stage .browser-pin-media-preview-audio { min-height: 80px; background: #f0f4fa; color: #5a6b82; }
  .browser-media-stage .browser-pin-media-preview video { width: 100%; max-height: 70vh; height: auto; display: block; background: #000; border-radius: 12px; }
  .browser-media-stage .browser-pin-media-preview audio { width: 100%; display: block; padding: 10px; box-sizing: border-box; }
  .browser-media-stage .browser-pin-media-preview.is-loading .browser-pin-media-pending { display: inline-flex; align-items: center; gap: 6px; }
  .browser-media-stage .browser-pin-media-preview.is-error { background: #fdecec; color: #b3261e; }
  .browser-pin-media-pending { padding: 6px 10px; }
</style>`;

function renderMediaRenderer(renderer: BrowserRendererDescriptor, kind: 'video' | 'audio'): string {
  const reference = text(renderer.data?.pinId) ? `metafile://${renderer.data?.pinId}` : '';
  const slotAttr = kind === 'video' ? 'data-browser-video-preview' : 'data-browser-audio-preview';
  const refAttr = reference ? ` data-browser-media-ref="${escapeHtml(reference)}"` : '';
  const message = kind === 'video' ? 'Loading video…' : 'Loading audio…';
  return `${MEDIA_STAGE_STYLE}<section class="browser-media-stage"><div class="browser-pin-media-preview browser-pin-media-preview-${kind}" ${slotAttr}${refAttr}><span class="browser-pin-media-pending">${escapeHtml(message)}</span></div></section>`;
}

export interface RenderResourceHtmlOptions {
  /**
   * Origin of the page that will host the rendered HTML (e.g.
   * 'http://127.0.0.1:8787'). When provided, the MetaApp html-frame sandbox
   * decision matches the client-side renderer: a frame URL that resolves to a
   * different origin keeps its own real origin (allow-same-origin) so its
   * storage persists, while same-origin frames stay opaque. Without a page
   * origin the conservative opaque sandbox is used.
   */
  pageOrigin?: string;
}

export function renderResourceHtml(resource: BrowserResourceEnvelope, options?: RenderResourceHtmlOptions): string {
  const renderer = resource.renderer;
  const pageOrigin = options?.pageOrigin;
  if (renderer.type === 'bot-page') return renderBotPageHtml(resource);
  if (renderer.type === 'html-iframe') return renderUrlRenderer(renderer, 'browser-html-frame', 'iframe', pageOrigin, isMetaAppUri(resource.normalizedUri || resource.uri));
  if (renderer.type === 'pdf') return renderUrlRenderer(renderer, 'browser-pdf', 'iframe');
  if (renderer.type === 'image') return renderUrlRenderer(renderer, 'browser-image', 'img');
  if (renderer.type === 'video') return renderMediaRenderer(renderer, 'video');
  if (renderer.type === 'audio') return renderMediaRenderer(renderer, 'audio');
  if (renderer.type === 'protocol-pin') return renderProtocolPinHtml(resource);
  if (renderer.type === 'pin-inspector') return renderPinInspectorHtml(resource);
  if (renderer.type === 'host-action') return renderHostAction(resource);
  const downloadUrl = safeResourceUrl(renderer.url);
  return `<section class="browser-empty-state"><h2>Unsupported renderer</h2><p>${escapeHtml(renderer.error || renderer.contentType || 'This resource type is not supported yet.')}</p>${downloadUrl ? `<a href="${escapeHtml(downloadUrl)}" target="_blank" rel="noopener">Download file</a>` : ''}</section>`;
}
