import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');
const PUB_DIR = path.join(WEB_DIR, 'public');

test('website pages include SEO tags, GA4 measurement ID, and legal routes', () => {
  const pages = [
    'index.html',
    'downloads.html',
    'about.html',
    'terms.html',
    'privacy.html',
    'license.html',
    'security.html',
    'app/index.html',
  ];

  for (const rel of pages) {
    const html = fs.readFileSync(path.join(PUB_DIR, rel), 'utf8');
    assert.match(html, /G-C6E7QEG63P/, `${rel} missing GA4 ID`);
    assert.match(html, /rel="canonical"/, `${rel} missing canonical link`);
    assert.match(html, /meta name="description"/, `${rel} missing meta description`);
  }

  const robots = fs.readFileSync(path.join(PUB_DIR, 'robots.txt'), 'utf8');
  assert.match(robots, /Sitemap: https:\/\/loradrop\.lorapok\.tech\/sitemap\.xml/);

  const sitemap = fs.readFileSync(path.join(PUB_DIR, 'sitemap.xml'), 'utf8');
  assert.match(sitemap, /https:\/\/loradrop\.lorapok\.tech\/app/);
  assert.match(sitemap, /https:\/\/loradrop\.lorapok\.tech\/terms/);
  assert.match(sitemap, /https:\/\/loradrop\.lorapok\.tech\/privacy/);
  assert.match(sitemap, /https:\/\/loradrop\.lorapok\.tech\/about/);

  const wranglerCfg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'wrangler.jsonc'), 'utf8'));
  assert.equal(wranglerCfg.routes[0].pattern, 'loradrop.lorapok.tech');
  assert.equal(wranglerCfg.durable_objects.bindings[0].class_name, 'LoraDropRoom');
});

test('frontend scripts pass syntax check', () => {
  execFileSync('node', [
    '--check',
    path.join(PUB_DIR, 'assets', 'analytics.js'),
    path.join(PUB_DIR, 'app', 'app.js'),
    path.join(PUB_DIR, 'app', 'sw.js'),
  ]);
});
