// Browser checks for the HIG adoption (bloxwap/hig#61), against the local static server.
import {expect, test} from '@playwright/test';

const PAGES = [['/', 200], ['/developers/', 200], ['/privacy/', 200], ['/no-such-page/', 404]];
const SDK_SITES = ['/chart/', '/hyperliquid/', '/smart-rpc/', '/agent-cli/', '/hig/', '/icons/', '/sfx/', '/haptic/', '/font/'];
const PUBLIC_REPOS = ['chart', 'hyperliquid', 'smart-rpc', 'agent-cli', 'hig', 'icons', 'font', 'sfx', 'haptic', 'screensaver'];

/** Resolves a HIG role to the computed colour the browser paints. */
const role = (page, name) => page.evaluate(name => {
  const probe = document.body.appendChild(document.createElement('i'));
  probe.style.color = `var(${name})`;
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
}, name);

/** Loads a page and fails on any local request that errors (fonts, CSS, images). */
async function open(page, path, status) {
  const failures = [];
  page.on('response', response => { if (response.status() >= 400 && response.url() !== page.url() && new URL(response.url()).pathname !== path) failures.push(`${response.status()} ${response.url()}`); });
  page.on('requestfailed', request => failures.push(`failed ${request.url()}`));
  const response = await page.goto(path);
  expect(response.status()).toBe(status);
  await page.evaluate(() => document.fonts.ready);
  return failures;
}

for (const [path, status] of PAGES) {
  test.describe(path, () => {
    test('loads HIG roles, Bloxwap fonts and every asset', async ({page}) => {
      const failures = await open(page, path, status);
      expect(failures).toEqual([]);
      const state = await page.evaluate(() => {
        const faces = [...document.fonts].filter(face => face.status === 'loaded').map(face => face.family.replace(/"/g, ''));
        const preloads = [...document.querySelectorAll('link[rel=preload][as=font]')].map(link => link.getAttribute('href'));
        return {
          background: getComputedStyle(document.documentElement).getPropertyValue('--hig-background').trim(),
          bodyFont: getComputedStyle(document.body).fontFamily,
          codeFont: getComputedStyle(document.querySelector('.eyebrow')).fontFamily,
          faces,
          preloads,
          sans: document.fonts.check('16px "Bloxwap Sans"'),
          mono: document.fonts.check('16px "Bloxwap Mono"'),
          bodyBackground: getComputedStyle(document.body).backgroundColor,
          bodyColor: getComputedStyle(document.body).color,
          icon: document.querySelector('link[rel=icon]').getAttribute('href'),
        };
      });
      expect(state.background).not.toBe('');
      expect(state.bodyFont).toMatch(/^"Bloxwap Sans"/);
      expect(state.codeFont).toMatch(/^"Bloxwap Mono"/);
      expect(state.faces).toEqual(expect.arrayContaining(['Bloxwap Sans', 'Bloxwap Mono']));
      expect(state.preloads).toEqual(expect.arrayContaining(['/assets/font/BloxwapSans-Variable.latin.woff2', '/assets/font/BloxwapMono-Variable.latin.woff2']));
      expect(state.sans).toBe(true);
      expect(state.mono).toBe(true);
      expect(state.bodyBackground).toBe(await page.evaluate(() => { const i = document.body.appendChild(document.createElement('i')); i.style.backgroundColor = 'var(--hig-background)'; const v = getComputedStyle(i).backgroundColor; i.remove(); return v; }));
      expect(state.bodyColor).toBe(await role(page, '--hig-text'));
      expect(state.icon).toBe('/icon.svg');
    });

    test('skip link is first and moves focus to the main target', async ({page}) => {
      await open(page, path, status);
      const skip = page.locator('.skip-link');
      const main = page.locator('main#main');
      await expect(skip).toHaveAttribute('href', '#main');
      await expect(main).toHaveAttribute('tabindex', '-1');
      await page.keyboard.press('Tab');
      await expect(skip).toBeFocused();
      await skip.hover();
      await expect(skip).toHaveCSS('color', await role(page, '--hig-onAction'));
      await expect(skip).toHaveCSS('text-decoration-line', 'none');
      expect(Number(await skip.evaluate(el => getComputedStyle(el).zIndex))).toBeGreaterThanOrEqual(100);
      await page.keyboard.press('Enter');
      await expect(main).toBeFocused();
    });

    test('footer headings and decorative arrows have accessible semantics', async ({page}) => {
      await open(page, path, status);
      await expect(page.locator('.footer-col h2')).toHaveText(['Product', 'Social', 'Company']);
      await expect(page.locator('.footer-col h4')).toHaveCount(0);
      await expect(page.locator('.footer-legal a')).toHaveText(['Terms', 'Privacy', 'llms.txt']);
      expect(await page.locator('a span[aria-hidden="true"]').count()).toBeGreaterThan(0);
      const exposedArrows = await page.locator('a').evaluateAll(links => links.flatMap(link => (
        [...link.childNodes].filter(node => node.nodeType === Node.TEXT_NODE && /[↗→]/.test(node.data)).map(node => node.data)
      )));
      expect(exposedArrows).toEqual([]);
    });

    test('every link and directory control shows the HIG focus ring from the keyboard', async ({page}) => {
      await open(page, path, status);
      const focus = await role(page, '--hig-focus');
      const count = await page.evaluate(() => {
        const links = [...document.querySelectorAll('a[href], input:checked')];
        const rings = [];
        const onFocusIn = () => {
          const el = document.activeElement;
          const style = getComputedStyle(el.closest('label') ?? el);
          const box = el.getBoundingClientRect();
          rings.push({
            index: links.indexOf(el),
            tag: el.tagName,
            href: el.getAttribute('href'),
            text: el.textContent.trim(),
            style: style.outlineStyle,
            width: parseFloat(style.outlineWidth),
            color: style.outlineColor,
            w: box.width,
            h: box.height,
          });
        };
        document.addEventListener('focusin', onFocusIn);
        window.__collectFocusRings = () => {
          document.removeEventListener('focusin', onFocusIn);
          return rings;
        };
        return links.length;
      });
      expect(count).toBeGreaterThan(5);
      for (let i = 0; i < count; i++) await page.keyboard.press('Tab');
      const rings = await page.evaluate(() => window.__collectFocusRings());
      expect(rings).toHaveLength(count);
      for (const [i, ring] of rings.entries()) {
        expect(['A', 'INPUT'], `Tab ${i + 1}`).toContain(ring.tag);
        expect(ring.style, `${ring.href} outline`).toBe('solid');
        expect(ring.width).toBeGreaterThanOrEqual(2);
        expect(ring.color).toBe(focus);
        expect(ring.w * ring.h).toBeGreaterThan(0);
        expect(ring.index, `Tab ${i + 1} reaches links in document order`).toBe(i);
      }
    });

    test('brand lockups scale with 200% root text', async ({page}) => {
      await page.setViewportSize({width: 1280, height: 900});
      await open(page, path, status);
      const measure = () => page.evaluate(() => [...document.querySelectorAll('.nav .brand img, .footer-brand .brand img')].map(img => {
        const box = img.getBoundingClientRect();
        return {where: img.closest('.nav') ? 'nav' : 'footer', loaded: img.complete && img.naturalWidth > 0, w: box.width, h: box.height};
      }));
      const base = await measure();
      expect(base.map(lockup => lockup.where)).toEqual(['nav', 'footer']);
      for (const lockup of base) expect(lockup.loaded, `${lockup.where} lockup loaded`).toBe(true);
      await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
      const large = await measure();
      for (const [i, lockup] of large.entries()) {
        expect(lockup.h, `${lockup.where} lockup height at 200% text`).toBeCloseTo(base[i].h * 2, 0);
        expect(lockup.w / lockup.h, `${lockup.where} lockup keeps its aspect ratio`).toBeCloseTo(base[i].w / base[i].h, 1);
      }
    });

    test('reflows without horizontal scrolling across narrow and zoomed viewports', async ({page}) => {
      await open(page, path, status);
      for (const [width, text] of [[320, '100%'], [320, '200%'], [390, '100%'], [1280, '200%']]) {
        await page.setViewportSize({width, height: 900});
        const overflow = await page.evaluate(size => {
          document.documentElement.style.fontSize = size === '100%' ? '' : size;
          window.scrollTo(0, 0);
          const limit = document.documentElement.clientWidth;
          const wide = [...document.querySelectorAll('body *')].filter(el => el.getBoundingClientRect().right > limit + 0.5).map(el => `${el.tagName.toLowerCase()}.${el.className}`);
          return {scroll: document.documentElement.scrollWidth, limit, wide};
        }, text);
        expect(overflow.wide, `${width}px with ${text} text`).toEqual([]);
        expect(overflow.scroll, `${width}px with ${text} text`).toBeLessThanOrEqual(overflow.limit);
      }
    });

    test('footer destinations use comfortable targets on narrow screens', async ({page}) => {
      await page.setViewportSize({width: 390, height: 900});
      await open(page, path, status);
      const targets = await page.locator('.footer-brand .brand, .footer-col a, .footer-legal a').evaluateAll(links => links.map(link => {
        const box = link.getBoundingClientRect();
        return {label: link.textContent.trim(), width: box.width, height: box.height};
      }));
      expect(targets.length).toBeGreaterThan(0);
      for (const target of targets) {
        expect(target.height, target.label).toBeGreaterThanOrEqual(48);
        expect(target.width, target.label).toBeGreaterThanOrEqual(48);
      }
    });
  });
}

test('selected categories remain legible under the pointer', async ({page}) => {
  await page.goto('/');
  const selected = page.locator('.categories label:has(:checked)');
  await selected.hover();
  await expect(selected).toHaveCSS('color', await role(page, '--hig-background'));
});

test('the hub and each project load their own glass artwork', async ({page}) => {
  await page.goto('/');
  const heroArt = await page.locator('main .art.mark').evaluate(async element => {
    const style = getComputedStyle(element, '::after');
    const image = new Image();
    image.src = style.backgroundImage.slice(5, -2);
    await image.decode();
    return new URL(image.src).pathname;
  });
  expect(heroArt).toBe('/assets/art/open-source.webp');

  const projectImgs = page.locator('main .project .art img');
  await expect(projectImgs).toHaveCount(PUBLIC_REPOS.length);
  const loadedPaths = [];
  for (let i = 0; i < PUBLIC_REPOS.length; i++) {
    const img = projectImgs.nth(i);
    await img.scrollIntoViewIfNeeded();
    await expect(img).toHaveAttribute('loading', 'lazy');
    await expect(img).toHaveAttribute('decoding', 'async');
    const info = await img.evaluate(async el => {
      await el.decode();
      return {pathname: new URL(el.currentSrc || el.src).pathname, width: el.naturalWidth, height: el.naturalHeight};
    });
    expect(info.width).toBe(608);
    expect(info.height).toBe(608);
    loadedPaths.push(info.pathname);
  }
  expect(loadedPaths).toEqual(PUBLIC_REPOS.map(repo => '/assets/art/' + repo + '.webp'));
});

test('directory filters and layout operate together from the keyboard', async ({page}) => {
  await page.goto('/');
  const projects = page.locator('.project:visible');
  const all = page.locator('input[value="all"]');
  await all.focus();
  await page.keyboard.press('ArrowRight');
  await expect(projects.locator('h2')).toHaveText(['Chart', 'Hyperliquid SDK', 'Smart RPC', 'Agent CLI']);
  await page.keyboard.press('ArrowRight');
  await expect(projects.locator('h2')).toHaveText(['HIG', 'Icons', 'Font', 'SFX', 'Haptic']);
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', {name: 'List view'})).toBeChecked();
  await expect(projects.locator('.art:visible')).toHaveCount(0);
  await page.getByRole('radio', {name: 'Apps'}).check();
  await expect(projects.locator('h2')).toHaveText(['Screensaver']);
  await all.check();
  await page.getByRole('radio', {name: 'Grid view'}).check();
  await expect(projects.locator('.art:visible')).toHaveCount(10);
  await expect(projects.locator('.project-actions a:first-child')).toHaveCount(10);
});

test('home project numbers use the readable muted text role', async ({page}) => {
  await page.goto('/');
  const numbers = page.locator('.exhibit-num');
  await expect(numbers).toHaveCount(10);
  const color = await numbers.first().evaluate(el => getComputedStyle(el).color);
  expect(color).toBe(await role(page, '--hig-muted'));
});

test('home links to every open-source project site and public repository', async ({page}) => {
  await page.goto('/');
  for (const site of [...SDK_SITES, '/screensaver/']) await expect(page.locator(`main a.card[href="${site}"]`)).toHaveCount(1);
  for (const repo of PUBLIC_REPOS) await expect(page.locator(`main a[href="https://github.com/bloxwap/${repo}"]`)).toHaveCount(1);
});

test('developer portal covers every SDK and avoids duplicate card links', async ({page}) => {
  await page.goto('/developers/');
  for (const name of ['Chart SDK', 'Hyperliquid SDK', 'Smart RPC', 'Agent CLI', 'HIG', 'Icons', 'SFX', 'Haptic', 'Font', 'Screensaver']) {
    await expect(page.locator('main h2', {hasText: new RegExp(`^${name}$`)})).toHaveCount(1);
  }
  for (const site of [...SDK_SITES, '/screensaver/']) expect(await page.locator(`main a[href^="${site}"]`).count()).toBeGreaterThanOrEqual(2);
  const cardHrefs = await page.locator('main .cards a.card').evaluateAll(links => links.map(link => link.getAttribute('href')));
  expect(new Set(cardHrefs).size).toBe(cardHrefs.length);
  const activeNav = page.locator('.nav-links a[aria-current="page"]');
  await activeNav.hover();
  await expect(activeNav).toHaveCSS('color', await role(page, '--hig-action'));
});

test('footer grid keeps balanced rows across desktop and tablet widths', async ({page}) => {
  for (const width of [840, 900]) {
    await page.setViewportSize({width, height: 900});
    await page.goto('/');
    const tops = await page.locator('.footer-col').evaluateAll(cols => cols.map(col => Math.round(col.getBoundingClientRect().top)));
    expect(new Set(tops).size, `footer columns align on one row at ${width}px`).toBe(1);
  }
});

test('primary action uses the action and onAction roles at the comfortable control height', async ({page}) => {
  await page.goto('/no-such-page/');
  const cta = page.locator('a.cta');
  const style = await cta.evaluate(el => { const s = getComputedStyle(el); return {background: s.backgroundColor, color: s.color, height: el.getBoundingClientRect().height}; });
  const action = await page.evaluate(() => { const i = document.body.appendChild(document.createElement('i')); i.style.backgroundColor = 'var(--hig-action)'; const v = getComputedStyle(i).backgroundColor; i.remove(); return v; });
  expect(style.background).toBe(action);
  expect(style.color).toBe(await role(page, '--hig-onAction'));
  expect(style.height).toBeGreaterThanOrEqual(48);
});

test('OG card metadata points at a 1200x630 image on every indexed page', async ({page, request}) => {
  for (const path of ['/', '/developers/', '/privacy/']) {
    await page.goto(path);
    const meta = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('meta[property^="og:"], meta[name^="twitter:"]')].map(m => [m.getAttribute('property') ?? m.getAttribute('name'), m.content])));
    expect(meta['og:image']).toBe('https://bloxwap.github.io/og/home.png');
    expect([meta['og:image:width'], meta['og:image:height']]).toEqual(['1200', '630']);
    expect(meta['twitter:card']).toBe('summary_large_image');
    for (const key of ['og:title', 'og:description', 'og:url', 'og:image:alt']) expect(meta[key], `${path} ${key}`).toBeTruthy();
  }
  const png = await (await request.get('/og/home.png')).body();
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
});
