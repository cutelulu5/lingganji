/**
 * Real WorkManager and UI with no Internet or API key. Run on an EMPTY disposable
 * debug AVD, with airplane mode enabled and Wi-Fi disabled. The test fixture
 * listens on host loopback only during this test. ADB reverse maps it to 127.0.0.1
 * on the emulator. No fixture code is included in the mobile APK.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { _android } from 'playwright-core';

const serial = process.env.EMULATOR_SERIAL;
assert.match(serial || '', /^emulator-\d+$/, 'A dedicated disposable test AVD is required');
const port = Number(process.env.ADB_PORT || 5037);
const adb = (...args) =>
  execFileSync('adb', ['-P', String(port), '-s', serial, ...args], { encoding: 'utf8' }).trim();
assert.equal(adb('shell', 'settings get global airplane_mode_on'), '1', 'Enable airplane mode');
assert.equal(adb('shell', 'settings get global wifi_on'), '0', 'Turn off Wi-Fi');
const devices = await _android.devices({ port, omitDriverInstall: true });
const device = devices.find((d) => d.serial() === serial);
assert.ok(device, 'Test AVD unavailable');
const calls = [];
const fixture = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part.toString();
  const data = JSON.parse(body);
  calls.push({ path: req.url, method: req.method, body: data, auth: !!req.headers.authorization });
  let content = 'OK';
  if (data.messages.length > 1) {
    content = data.messages[1].content.includes('本期与上期')
      ? '从整理习惯到阅读线索，建议先看 [[1]]。'
      : JSON.stringify({
          summary: '不联网也能处理本地文章。',
          tags: ['离线整理'],
          key_points: ['给相近的笔记建立关联。'],
          edges: [],
        });
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
});
let remote;
const note = '随笔本机队列';
const waiting = '等待网页队列';
try {
  const view = await device.webView({ pkg: 'cn.lingganji.mobile' }, { timeout: 7000 });
  const pg = await view.page();
  pg.setDefaultTimeout(10500);
  const button = (name) => pg.getByRole('button', { name, exact: true }).first();
  const press = (name) => button(name).click();
  const label = (name) => pg.getByText(name, { exact: true }).filter({ visible: true }).first();
  const enter = (name, value) => pg.getByPlaceholder(name).filter({ visible: true }).first().fill(value);
  const toggle = (name) => pg.getByRole('switch', { name, exact: true }).click();
  const back = () => press('返回');
  await pg.locator('.base:not([aria-hidden=true]) .home').waitFor();
  const count = async () => Number((await pg.locator('.library-heading small').allTextContents())[0] || '0');
  assert.equal(await count(), 0, 'Use a fresh AVD with no saved articles');
  await press('设置');
  await label('可选 · OpenAI 兼容接口').waitFor();
  await pg.locator('button[aria-label="离线模式"][aria-checked=false]').waitFor();
  await pg.locator('.action-row').filter({ hasText: '模型设置' }).first().click();
  await new Promise((resolve, reject) => fixture.once('error', reject).listen(0, '127.0.0.1', resolve));
  remote = adb('reverse', '--no-rebind', 'tcp:0', 'tcp:' + fixture.address().port);
  assert.match(remote, /^\d+$/);
  await enter('https://api.openai.com/v1', 'http://127.0.0.1:' + remote + '/v1');
  await enter('填写服务提供的模型 ID', 'local-test');
  await toggle('接口无需密钥');
  await press('测试连接');
  await label('连接成功，模型已响应。').waitFor();
  await toggle('自动整理新收藏');
  await press('保存设置');
  await press('允许并保存');
  await label('local-test · 自动整理').waitFor();
  await back();
  console.log('✓ Test and persist an optional phone-local model with no key');
  await press('添加灵感');
  await enter('粘贴文章链接', 'https://example.invalid/lingganji-loopback');
  await enter('默认使用文章标题', waiting);
  await press('保存到手机');
  await label(waiting).waitFor();
  await press('添加灵感');
  await press('随笔');
  await enter('自动从内容中提取', note);
  await enter('写下此刻的灵感', '每周回顾一次已经读过的文章。');
  await press('保存到手机');
  await label(note).click();
  await label('不联网也能处理本地文章。').waitFor({ timeout: 30000 });
  await label('给相近的笔记建立关联。').waitFor();
  assert.equal(calls.length, 2);
  assert.match(calls[1].body.messages[1].content, /每周回顾一次/);
  assert.doesNotMatch(calls[1].body.messages[1].content, /example\.invalid/);
  await back();
  await label(waiting).click();
  await label('已保存链接，联网后会尝试读取原文。').waitFor();
  await back();
  console.log('✓ On-device summary succeeds in airplane mode while the web link waits for connectivity');
  await press('回顾');
  await press('生成模型回顾');
  await press('生成回顾');
  await label('《' + note + '》').click();
  await pg.locator('.reader h1').waitFor();
  assert.equal(await pg.locator('.reader h1').innerText(), note);
  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.equal(c.method, 'POST');
    assert.equal(c.path, '/v1/chat/completions');
    assert.equal(c.body.model, 'local-test');
    assert.equal(c.auth, false);
    assert.equal(c.body.stream, false);
  }
  console.log('✓ Cited model review opens the original article');
  await back();
  await press('收藏');
  await press('设置');
  await pg.locator('.action-row').filter({ hasText: '模型设置' }).first().click();
  await press('清除模型配置');
  await press('清除');
  await label('可选 · OpenAI 兼容接口').waitFor();
  await back();
  for (const name of [waiting, note]) {
    await label(name).click();
    await press('更多操作');
    await label('删除收藏').click();
    await press('删除');
    await pg.locator('.base:not([aria-hidden=true]) .home').waitFor();
    await pg.getByText(name, { exact: true }).filter({ visible: true }).first().waitFor({ state: 'hidden' });
  }
  assert.equal(await count(), 0);
  console.log('✓ Removed only the fixture configuration and its two generated articles');
} finally {
  if (remote && /^\d+$/.test(remote)) adb('reverse', '--remove', 'tcp:' + remote);
  fixture.closeAllConnections();
  fixture.close();
  await Promise.all(devices.map((connected) => connected.close()));
}
