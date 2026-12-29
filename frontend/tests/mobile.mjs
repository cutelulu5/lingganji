/**
 * End-to-end test of the installed, debuggable APK in an Android emulator.
 * Requires the app started on a dedicated test AVD. No local web server.
 * Run: ADB_PORT=5037 EMULATOR_SERIAL=emulator-5554 npm test
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { _android } from 'playwright-core';

const serial = process.env.EMULATOR_SERIAL;
assert.match(serial || '', /^emulator-\d+$/, 'Use a dedicated AVD and set EMULATOR_SERIAL');
const devices = await _android.devices({
  port: Number(process.env.ADB_PORT || 5037),
  omitDriverInstall: true,
});
const device = devices.find((d) => d.serial() === serial);
assert.ok(device, 'Test AVD unavailable');
const pkg = 'cn.lingganji.mobile';
const view = await device.webView({ pkg }, { timeout: 9000 });
const pg = await view.page();
const problems = [];
pg.on('pageerror', (e) => problems.push(e.message));
pg.setDefaultTimeout(6000);
const button = (name) => pg.getByRole('button', { name, exact: true }).first();
const press = (name) => button(name).click();
const label = (name) => pg.getByText(name, { exact: true }).filter({ visible: true }).first();
const shown = async (name) => label(name).waitFor();
const enter = (name, value) => pg.getByPlaceholder(name).filter({ visible: true }).first().fill(value);
const back = () => press('返回');
const tokens = Date.now().toString().slice(-8);
const first = '光线与相机 ' + tokens;
const second = '森林观察手记 ' + tokens;
const third = '阅读的节奏 ' + tokens;
const formulas = '公式排版 ' + tokens;
const topic = '夜行' + tokens;
const secret = '夜路需要留白 ' + tokens;
const link = 'https://www.xiaohongshu.com/explore/lingganji' + tokens;
const share = (url) =>
  execFileSync('adb', [
    '-P',
    process.env.ADB_PORT || '5037',
    '-s',
    serial,
    'shell',
    "am start -W -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT '「" +
      first +
      '」 ' +
      url +
      " 复制后打开小红书' -p " +
      pkg,
  ]);
const check = (message) => console.log('✓ ' + message);
const add = async (title, body, tags) => {
  await press('添加灵感');
  await press('随笔');
  await enter('自动从内容中提取', title);
  await enter('写下此刻的灵感', body);
  await enter('例如 阅读，设计', tags);
  await press('保存到手机');
  await shown(title);
};
const inHome = async () => {
  await pg.locator('.base:not([aria-hidden=true]) .home').waitFor();
};
const homeSearch = async (title) => {
  await press('搜索');
  await enter('搜索标题、正文、想法和标签', title);
  await label(title).click();
  await pg.locator('.screen[aria-hidden=false] .reader').waitFor();
};

try {
  await inHome();
  const initiallyOffline = await pg.locator('.offline-indicator').isVisible();
  const initialCount = Number((await pg.locator('.library-heading small').allTextContents())[0] || '0');
  if (!initiallyOffline) {
    await press('设置');
    await pg.getByRole('switch', { name: '离线模式' }).click();
    await pg.locator('button[aria-label="离线模式"][aria-checked=true]').waitFor();
    await back();
  }
  await share(link + '?xsec_token=mock1');
  await pg.getByRole('dialog', { name: '添加灵感' }).waitFor();
  assert.equal(await pg.getByPlaceholder(first).count(), 1);
  await pg.getByRole('switch', { name: '自动读取原文' }).click();
  await enter('例如 阅读，设计', topic + '，摄影');
  await press('保存到手机');
  await shown(first);
  await share(link + '?xsec_token=mock2');
  await press('保存到手机');
  await pg.locator('.reader h1').waitFor();
  assert.equal(await pg.locator('.reader h1').innerText(), first);
  check('Android share intent, noisy short text, canonical duplicate and preserved title');
  const panel = pg.locator('.reader .status-card').first();
  const layout = await panel.evaluate((node) => ({
    width: node.clientWidth,
    scroll: node.scrollWidth,
    heights: [...node.querySelectorAll('button')].map((el) => el.offsetHeight),
  }));
  assert.ok(layout.scroll <= layout.width + 1);
  assert.equal(layout.heights.length, 3);
  assert.ok(layout.heights.every((height) => height >= 44));
  await press('浏览器辅助收藏');
  await pg.getByRole('alertdialog', { name: '当前处于离线模式' }).waitFor();
  await press('取消');
  assert.equal(await pg.locator('.reader h1').innerText(), first);
  check('Assisted save is visible for a link-only item and respects the offline switch');
  await press('补充内容');
  await enter('粘贴正文', '山路上拍照时，留意光线的角度。**摄影**让人发现许多细节。');
  await press('保存修改');
  await pg.locator('.reader .markdown strong').waitFor();
  await press('加星标');
  await button('取消星标').waitFor();
  await press('标为已读');
  await button('标为未读').waitFor();
  await press('写想法');
  await enter('为什么收藏它', secret);
  await press('保存想法');
  await shown(secret);
  await back();
  await inHome();
  assert.equal(Number(await pg.locator('.library-heading small').innerText()), initialCount + 1);
  await press('星标');
  await shown(first);
  await press('未读');
  assert.equal(await label(first).count(), 0);
  await press('全部');
  check('Offline edit, Markdown, favorite, read state, personal note and filters');
  await add(second, '在林间记录每一次光线变化。', topic);
  await add(third, '阅读的时候留出一段时间专心思考。', '阅读');
  await press('搜索');
  await enter('搜索标题、正文、想法和标签', secret);
  await label(first).click();
  await button('管理关联').waitFor();
  await press('管理关联');
  await press('延伸阅读');
  await enter('写下这两篇内容的联系', '从观察自然到摄影实践');
  await press('保存关联');
  await shown('从观察自然到摄影实践');
  await press('在图谱中查看');
  await pg.locator('.screen[aria-hidden=false] .map-panel').waitFor();
  assert.ok((await pg.locator('.screen[aria-hidden=false] .constellation line').count()) >= 1);
  await press('放大图谱');
  await press('复位图谱');
  await back();
  await back();
  await back();
  check('Full-text search of personal notes, manual edge and graph focus');
  await press('线索');
  await enter('查找主题', topic);
  await pg.locator('.trail-item').first().click();
  await pg.locator('.timeline').waitFor();
  assert.equal(await pg.locator('.timeline > button').count(), 2);
  await back();
  await press('图谱');
  await press('图谱洞察');
  await pg.locator('.insights').waitFor();
  await press('关闭');
  await press('回顾');
  await shown('最近在关注');
  for (const days of [30, 90, 7]) {
    await press('近 ' + days + ' 天');
    await pg.locator('.bars-' + days).waitFor();
  }
  assert.ok(Number(await pg.locator('.review-metrics b').first().innerText()) >= 3);
  await pg.locator('.review-story .inline-link').first().click();
  await pg.locator('.reader').waitFor();
  await back();
  check('Topic timeline, graph analysis, all three review windows and cited navigation');
  await press('设置');
  await press('深色');
  await pg.locator('html.dark').waitFor();
  await press('跟随系统');
  await pg.locator('.action-row').filter({ hasText: '模型设置' }).first().click();
  assert.equal(await button('测试连接').isDisabled(), true);
  await back();
  await back();
  await press('收藏');
  await homeSearch(third);
  await press('更多操作');
  await pg.getByRole('dialog').locator('button').filter({ hasText: '归档' }).first().click();
  await shown('已归档');
  await back();
  await back();
  await press('归档');
  await label(third).click();
  await press('移出归档');
  await button('标为已读').waitFor();
  await back();
  await press('全部');
  check('Dark theme, offline model gate and archive restoration');
  const equation = String.raw`A = \frac{b_1 h}{2}`;
  const longEquation = Array.from({ length: 14 }, (_, i) => 'x_{' + i + '}').join(' + ');
  await add(
    formulas,
    [
      '价格 $5 和 $8，底边 $$b_1$$，高 $$h$$。',
      '$$\n' + equation + '\n$$',
      '| 符号 | 含义 |\n| --- | --- |\n| $$A$$ | 面积 |',
      '$$\n' + longEquation + '\n$$',
      '错误公式 $$\\unknowncommand{x}$$ 后仍有文字。',
      '行内代码 `$$code$$`',
      '~~~js\nconst x = "$$";\n~~~',
      '![行内公式](https://example.org/image.png)',
      '![配图](https://example.org/remote.png)',
      '![配图](media/' + 'a'.repeat(64) + '.jpg)',
      '$$\\includegraphics{https://example.org/image.png}$$',
    ].join('\n\n'),
    '几何'
  );
  await homeSearch(formulas);
  const body = pg.locator('.reader .markdown');
  await body.locator('.katex-display').first().waitFor();
  await pg.evaluate(() => document.fonts.ready);
  assert.equal(await body.locator('table .katex').count(), 1);
  assert.equal(await body.locator('.equation.block').count(), 2);
  assert.equal(await body.locator('.equation.block annotation').first().textContent(), equation);
  assert.equal(await body.locator('img').count(), 0);
  assert.equal(await body.locator('pre code').count(), 1);
  assert.match(await body.innerText(), /价格 \$5 和 \$8/);
  assert.match(await body.innerText(), /\$\$code\$\$/);
  assert.match(await body.innerText(), /后仍有文字/);
  assert.match(await body.locator('.math-source').first().textContent(), /unknowncommand/);
  const scroll = await body
    .locator('.equation.block')
    .last()
    .evaluate((el) => {
      const reader = el.closest('.reader');
      el.scrollLeft = el.scrollWidth;
      return { moved: el.scrollLeft > 0, overflow: reader.scrollWidth - reader.clientWidth };
    });
  assert.ok(scroll.moved && scroll.overflow <= 1);
  await back();
  await back();
  check('Offline in-place math, tables, wide equations, prices, code and safe fallback');
  for (const name of [formulas, third, second, first]) {
    await homeSearch(name);
    assert.equal(await pg.locator('.reader h1').innerText(), name);
    await press('更多操作');
    await pg.getByText('删除收藏', { exact: true }).filter({ visible: true }).first().click();
    await press('删除');
    await pg.locator('.screen[aria-hidden=false] .finder input').waitFor();
    await back();
  }
  if (!initiallyOffline) {
    await press('设置');
    await pg.getByRole('switch', { name: '离线模式' }).click();
    await pg.locator('button[aria-label="离线模式"][aria-checked=false]').waitFor();
    await back();
  }
  await inHome();
  assert.equal(
    Number((await pg.locator('.library-heading small').allTextContents())[0] || '0'),
    initialCount
  );
  assert.deepEqual(problems, []);
  check('Only generated test articles deleted, original item count restored');
} catch (e) {
  console.error('UI failure', e.message);
  console.error(
    'Visible controls:',
    await pg
      .locator('button:visible')
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute('aria-label') || n.textContent.slice(0, 16)).slice(-20)
      )
  );
  process.exitCode = 1;
} finally {
  await Promise.all(devices.map((connected) => connected.close()));
}
