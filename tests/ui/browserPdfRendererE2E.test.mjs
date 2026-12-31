// E2E regression: PDF resources rendered inside Browser's pdf iframe must load
// in Chromium's built-in PDF viewer without being blocked by iframe sandbox
// flags (any sandbox attribute sets WebSandboxFlags::kPlugins and causes
// Chromium to abort PDF navigation with net::ERR_BLOCKED_BY_CLIENT).
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

const standalone = await import('../../packages/host-standalone/dist/index.js');

const SAMPLE_PIN_ID = 'f038f3f06c0781e24cc89c25e5145fd225c13309acdad2db7b911d99aa160c98i0';
const CHROME_PDF_VIEWER_PREFIX = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';

const MINIMAL_PDF = Buffer.from(
  '%PDF-1.4\n' +
  '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
  '2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n' +
  '3 0 obj<</Type/Page/MediaBox[0 0 200 200]/Parent 2 0 R>>endobj\n' +
  'xref\n0 4\n' +
  '0000000000 65535 f \n' +
  '0000000009 00000 n \n' +
  '0000000054 00000 n \n' +
  '0000000105 00000 n \n' +
  'trailer<</Size 4/Root 1 0 R>>\n' +
  'startxref\n171\n%%EOF\n',
);

async function startUpstreamFixtureServer(t) {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const addr = server.address();
    const origin = `http://127.0.0.1:${addr.port}`;

    if (reqUrl.pathname === `/pin/${SAMPLE_PIN_ID}`) {
      const payload = JSON.stringify({
        code: 1,
        data: {
          id: SAMPLE_PIN_ID,
          path: '/file/index',
          globalMetaId: 'idq1zfazvxaq69uw6txe3ewce30ewyhy9a7mzykgv0',
          address: '12ghVWG1yAgNjzXj4mr3qK9DgyornMUikZ',
          timestamp: 1770037281,
          contentType: 'metafile/index;utf-8',
          contentTypeDetect: 'text/plain; charset=utf-8',
          contentSummary: JSON.stringify({
            name: 'MetaWeb_Whitepaper.pdf',
            dataType: 'application/pdf;binary',
            fileSize: MINIMAL_PDF.length,
            chunkNumber: 1,
          }),
        },
      });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(payload);
      return;
    }

    if (reqUrl.pathname === `/metafile-indexer/api/v1/files/accelerate/content/${SAMPLE_PIN_ID}`) {
      res.writeHead(307, {
        'content-type': 'application/pdf;binary',
        'content-disposition': 'attachment; filename="MetaWeb_Whitepaper.pdf"',
        location: `${origin}/oss/${SAMPLE_PIN_ID}.pdf`,
      });
      res.end();
      return;
    }

    if (reqUrl.pathname === `/oss/${SAMPLE_PIN_ID}.pdf`) {
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': MINIMAL_PDF.length,
      });
      res.end(MINIMAL_PDF);
      return;
    }

    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });

  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.equal(typeof address, 'object');
  return `http://127.0.0.1:${address.port}`;
}

test('metafile PDF deep link renders in Chromium PDF viewer without ERR_BLOCKED_BY_CLIENT (e2e)', async (t) => {
  const upstreamBaseUrl = await startUpstreamFixtureServer(t);
  const browserServer = standalone.createStandaloneBrowserServer({
    env: {
      METABOT_BROWSER_MANAPI_BASE_URL: upstreamBaseUrl,
      METABOT_BROWSER_METAFILE_CONTENT_BASE_URL: `${upstreamBaseUrl}/metafile-indexer`,
      METABOT_BROWSER_METASO_P2P_BASE_URL: upstreamBaseUrl,
    },
    enablePreviewOriginServer: false,
  });
  t.after(() => new Promise((resolve) => browserServer.close(resolve)));
  await new Promise((resolve) => browserServer.listen(0, '127.0.0.1', resolve));
  const address = browserServer.address();
  assert.equal(typeof address, 'object');
  const browserBaseUrl = `http://127.0.0.1:${address.port}`;

  const playwright = await import('playwright');
  // Use full Chromium (channel: 'chromium') rather than chromium_headless_shell
  // because only full Chromium bundles the built-in PDF viewer extension that
  // enforces WebSandboxFlags::kPlugins. Fall back to system Chrome when
  // Playwright's bundled chromium revision is not downloaded locally.
  let browser;
  try {
    browser = await playwright.chromium.launch({ channel: 'chromium' });
  } catch (error) {
    if (error instanceof Error && /Executable doesn't exist/i.test(error.message)) {
      browser = await playwright.chromium.launch({ channel: 'chrome' });
    } else {
      throw error;
    }
  }
  t.after(() => browser.close());

  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 } });
  t.after(() => context.close());
  const page = await context.newPage();

  const failedRequests = [];
  const downloads = [];
  page.on('requestfailed', (req) => {
    failedRequests.push({ url: req.url(), errorText: req.failure()?.errorText ?? '' });
  });
  page.on('download', (download) => {
    downloads.push(download.suggestedFilename());
  });

  await page.goto(`${browserBaseUrl}/browser/metafile/${SAMPLE_PIN_ID}.pdf`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelector('[data-browser-status-state]')?.textContent?.trim() === 'resolved',
    null,
    { timeout: 10000 },
  );

  const iframe = page.locator('iframe.browser-pdf');
  await iframe.waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await iframe.getAttribute('sandbox'), null, 'PDF iframe must not set a sandbox attribute');
  assert.equal(
    await iframe.getAttribute('src'),
    `${upstreamBaseUrl}/metafile-indexer/api/v1/files/accelerate/content/${SAMPLE_PIN_ID}`,
  );

  // Wait for Chromium's built-in PDF viewer extension frame to attach.
  const deadline = Date.now() + 10000;
  let pdfViewerFrame = null;
  while (Date.now() < deadline) {
    pdfViewerFrame = page.frames().find((frame) => frame.url().startsWith(CHROME_PDF_VIEWER_PREFIX));
    if (pdfViewerFrame) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const frameUrls = page.frames().map((frame) => frame.url());
  assert.deepEqual(
    failedRequests.filter((entry) => entry.url.includes(SAMPLE_PIN_ID)),
    [],
    `PDF request must not fail (e.g. ERR_BLOCKED_BY_CLIENT); got: ${JSON.stringify(failedRequests)}`,
  );
  assert.equal(downloads.length, 0, `PDF should render inline, not download; got: ${JSON.stringify(downloads)}`);
  assert.ok(
    frameUrls.some((url) => url === `${upstreamBaseUrl}/oss/${SAMPLE_PIN_ID}.pdf`),
    `expected redirected PDF frame to commit; frames: ${JSON.stringify(frameUrls)}`,
  );
  assert.ok(
    pdfViewerFrame,
    `expected Chromium built-in PDF viewer extension frame to load; frames: ${JSON.stringify(frameUrls)}`,
  );
  assert.equal(
    frameUrls.some((url) => url.startsWith('chrome-error://')),
    false,
    `PDF iframe must not fall back to chrome-error; frames: ${JSON.stringify(frameUrls)}`,
  );
});
