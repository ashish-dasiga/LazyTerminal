import express from 'express';
import fs from 'fs';
import path from 'path';

/**
 * The phone web app, served by the PC at http://<pc-ip>:<port>/phone/ for phones that can't
 * install the Android app (iPhone and iPad: a native iOS app needs a paid Apple developer
 * account). Safari opens it, and Share > Add to Home Screen turns it into a full-screen app
 * with its own icon. It talks to this same PC, so no address needs typing.
 *
 * Served to every device on the network, also in the installed PC app (pcOnly), because it is
 * the phone side, never the PC window. The PC window itself still shows only the PC host.
 */
export const PHONE_APP_PATH = '/phone';

export function phoneWebAppManifest() {
  return {
    name: 'Lazy Terminal',
    short_name: 'LazyTerminal',
    description: 'Control the terminal, files, Git and AI tools on your PC from your phone.',
    id: `${PHONE_APP_PATH}/`,
    start_url: './?source=pwa',
    scope: './',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#07080a',
    theme_color: '#07080a',
    icons: [{ src: './icon.jpeg', type: 'image/jpeg', sizes: '512x512', purpose: 'any' }],
  };
}

/** The built index.html, adjusted for /phone/: Home Screen app tags and the /phone/ manifest. */
export function renderPhoneIndexHtml(indexHtml: string): string {
  const iosTags = [
    '<meta name="apple-mobile-web-app-capable" content="yes" />',
    '<meta name="mobile-web-app-capable" content="yes" />',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black" />',
    '<meta name="apple-mobile-web-app-title" content="LazyTerminal" />',
    '<meta name="format-detection" content="telephone=no" />',
  ].join('\n    ');
  let html = indexHtml.replace(/<link[^>]*rel="manifest"[^>]*>/i, '');
  html = html.replace(
    /<\/head>/i,
    `    ${iosTags}\n    <link rel="manifest" href="./manifest.webmanifest" />\n  </head>`
  );
  return html;
}

export function mountPhoneWebApp(app: express.Express, distPath: string): void {
  const indexPath = path.join(distPath, 'index.html');
  if (!fs.existsSync(indexPath)) return;

  const sendIndex: express.RequestHandler = (_req, res) => {
    try {
      const html = renderPhoneIndexHtml(fs.readFileSync(indexPath, 'utf8'));
      res.setHeader('Cache-Control', 'no-cache');
      res.status(200).type('html').send(html);
    } catch {
      res.status(404).type('text/plain').send('Phone app not found.');
    }
  };

  // Relative asset paths (./assets/...) need the trailing slash.
  // (Express matches /phone and /phone/ alike, so check the raw path.)
  app.get(PHONE_APP_PATH, (req, res, next) => {
    if (req.originalUrl.split('?')[0] !== PHONE_APP_PATH) {
      next();
      return;
    }
    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    res.redirect(302, `${PHONE_APP_PATH}/${query}`);
  });
  app.get(`${PHONE_APP_PATH}/`, sendIndex);
  app.get(`${PHONE_APP_PATH}/index.html`, sendIndex);
  app.get(`${PHONE_APP_PATH}/manifest.webmanifest`, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.status(200).type('application/manifest+json').send(JSON.stringify(phoneWebAppManifest()));
  });
  app.use(PHONE_APP_PATH, express.static(distPath, { index: false }));
  // Anything else under /phone/ is a screen of the single-page app.
  app.get(`${PHONE_APP_PATH}/*`, (req, res, next) => {
    if (path.extname(req.path)) {
      next();
      return;
    }
    sendIndex(req, res, next);
  });
}

/** A browser on an iPhone or iPad (iPadOS reports a Mac, but has a touch screen). */
export function isAppleMobileUserAgent(ua: string | undefined): boolean {
  return /iPhone|iPad|iPod/i.test(ua || '');
}
