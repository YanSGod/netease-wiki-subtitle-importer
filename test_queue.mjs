import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const source = fs.readFileSync(new URL('./queue.js', import.meta.url), 'utf8');
const code = new vm.Script('(' + source + ')');
const KEY = 'ncm-wiki:queue:v3';
const route = id => 'https://music.163.com/#/wiki/song?songId=' + id + '&type=2';
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function setup(t, id = '100') {
  const dom = new JSDOM('<div id="bar"></div>', { url: route(id), runScripts: 'outside-only' });
  const w = dom.window;
  const host = w.document.querySelector('#bar').attachShadow({ mode: 'open' });
  const make = code.runInContext(dom.getInternalVMContext());
  const local = w.localStorage;
  const readFile = f => new Promise((resolve, reject) => {
    const reader = new w.FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsText(f);
  });
  const control = name => host.querySelector('[data-queue="' + name + '"]');
  const status = () => host.querySelector('.nq-status').textContent;
  const confirm = [], warnings = [], opened = [], exports = [];
  const file = (name, text) => {
    const f = new w.File([text], name);
    if (!f.text) f.text = () => readFile(f);
    return f;
  };
  const p = {
    w, host, local, confirm, warnings, opened, exports, control, status, file, allow: true,
    get rows() { return JSON.parse(local.getItem(KEY) || '{"items":[]}').items; },
    get current() { return this.rows.find(row => row.id === '100' && row.kind === 'song'); },
    async inspect(f) {
      const text = await readFile(f);
      if (text === 'BAD') throw new Error('错误时间标签');
      return { name: f.name, text, summary: '通过检查' };
    },
    mount(number = id) {
      this.api?.destroy();
      w.history.replaceState({}, '', route(number));
      this.api = make({
        container: host, songId: number, notify: (...args) => warnings.push(args), currentTitle: () => '当前曲',
        inspectFile: f => this.inspect(f),
        openFiles: async files => {
          const data = await Promise.all(Array.from(files, async f => ({ name: f.name, text: await readFile(f) })));
          opened.push(data);
        }
      });
    },
    set(name, value) {
      const el = control(name);
      el.value = value;
      el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    },
    async click(name) {
      const el = control(name);
      assert.ok(el, '找不到控件 ' + name);
      el.click();
      await tick();
    },
    async add(text) { this.set('ids', text); await this.click('add'); },
    async save(value, note = '') { this.set('status', value); this.set('note', note); await this.click('save'); },
    async files(list, type = 'files') {
      const el = control(type);
      Object.defineProperty(el, 'files', { value: list, configurable: true });
      el.dispatchEvent(new w.Event('change', { bubbles: true }));
      await this.idle();
    },
    async idle() {
      for (let n = 0; n < 200; n++) {
        await tick();
        if (!host.querySelector('[aria-busy=true]')) return;
      }
      assert.fail('队列操作超时');
    }
  };
  w.confirm = text => { confirm.push(text); return p.allow; };
  w.URL.createObjectURL = blob => { exports.push(readFile(blob)); return 'blob:test'; };
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () { assert.equal(this.getAttribute('href'), 'blob:test'); };
  w.fetch = () => assert.fail('本地队列不能发出网络请求');
  t.after(() => { p.api.destroy(); dom.window.close(); });
  p.mount();
  return p;
}

test('歌曲与歌单分开去重，不保存 URL 附加参数，拒绝含糊的 ID 和其他域名', async t => {
  const p = setup(t);
  await p.add('100，100 101\n歌单:100 https://music.163.com/#/playlist?id=303&extra=discard https://music.163.com/song?id=404 ' +
    'https://example.org/song?id=333 010 123.4 https://music.163.com/song?id=4&id=5');
  assert.deepEqual(p.rows.map(r => r.kind + ':' + r.id), ['song:100', 'song:101', 'playlist:100', 'playlist:303', 'song:404']);
  assert.ok(!p.local.getItem(KEY).includes('discard'));
  assert.match(p.status(), /跳过 4 项/);
  p.set('filter', 'playlist');
  assert.equal(p.host.querySelectorAll('[data-task]').length, 2);
  assert.equal(p.control('status').hidden, true);
  assert.equal(p.host.querySelector('.nq-detail a').href, 'https://music.163.com/#/playlist?id=100');
  p.set('filter', 'all');
  p.set('search', '404');
  assert.equal(p.host.querySelectorAll('[data-task]').length, 1);
  assert.equal(p.host.querySelector('.nq-detail a').href, route('404'));
  assert.equal(p.host.querySelector('.nq-detail a').rel, 'noopener noreferrer');
  assert.equal(p.opened.length, 0);
});

test('同曲卡片只创建待办，队列状态跟随本曲写入和撤销，重复点击保留已手动确认的进度', async t => {
  const p = setup(t);
  const candidate = { id: '100', name: '曲目', artist: '演唱者', album: '专辑甲', apiKey: 'ignore' };
  assert.equal(p.api.addCandidate(candidate), true);
  assert.equal(p.current.title, '曲目 · 演唱者');
  assert.match(p.current.note, /专辑甲/);
  assert.ok(!p.local.getItem(KEY).includes('ignore'));
  assert.equal(p.current.status, 'todo');
  p.api.onWritten();
  assert.equal(p.current.status, 'written');
  p.api.onUndo();
  assert.equal(p.current.status, 'todo');
  await p.save('ready','已听校');
  p.api.onWritten();
  assert.equal(p.current.status,'written');
  p.api.onUndo();
  assert.equal(p.current.status,'ready');
  await p.save('received','已核收件');
  p.api.onWritten();
  assert.equal(p.current.status,'received');
  await p.save('returned', '退回的原因');
  p.api.onWritten();
  assert.equal(p.current.status, 'written');
  p.api.onUndo();
  assert.equal(p.current.status, 'returned');
  assert.equal(p.current.note, '退回的原因');
  p.api.onWritten();
  p.allow = false;
  await p.save('pending', '待审');
  assert.equal(p.current.status, 'written');
  p.allow = true;
  await p.click('save');
  assert.equal(p.current.status, 'pending');
  p.api.onUndo();
  p.api.onWritten();
  assert.equal(p.current.status, 'pending');
  await p.save('approved', '复核通过');
  const snapshot = p.local.getItem(KEY);
  assert.equal(p.api.addCandidate(candidate), true);
  p.api.onWritten();
  assert.equal(p.local.getItem(KEY), snapshot);
  assert.equal(p.current.history.at(-1).status, 'approved');
  assert.ok(p.current.history.every(e => Number.isFinite(Date.parse(e.at))));
  await p.click('history');
  assert.match(p.host.querySelector('.nq-history').textContent, /退回的原因/);
});

test('批量歌词按文件名配对，坏文件整组跳过，同名冲突不覆盖，仅本曲可手动预览', async t => {
  const p = setup(t);
  const pair = [p.file('100_译文.lrc', '译文'), p.file('100_原文.lrc', '原文')];
  await p.files([...pair, ...pair, p.file('201_原文.lrc', 'BAD'), p.file('201_译文.lrc', '孤立'),
    p.file('202_A.lrc', '第一份'), p.file('202_B.lrc', '第二份'), p.file('203_原文.lrc', '其他'),
    p.file('Artist-2020.lrc', '不猜'), p.file('01_123456.lrc', '不猜')]);
  assert.deepEqual(p.rows.map(t => t.id), ['100','203']);
  assert.deepEqual(p.current.files.map(f => f.name), ['100_原文.lrc', '100_译文.lrc']);
  assert.equal(p.opened.length, 0);
  assert.match(p.host.querySelector('.nq-issues').textContent, /错误时间标签/);
  await p.files([p.file('100_原文.lrc', '覆盖')]);
  assert.equal(p.current.files[0].text, '原文');
  await p.click('preview');
  for (let i = 0; i < 100 && !p.opened.length; i++) await tick();
  assert.deepEqual(p.opened, [[{ name: '100_原文.lrc', text: '原文' }, { name: '100_译文.lrc', text: '译文' }]]);
  assert.equal(p.current.status, 'todo');
  p.host.querySelector('[data-task="song:203"]').click();
  assert.ok(p.control('preview').hidden);
  await p.click('preview');
  assert.equal(p.opened.length, 1);
  p.mount('203');
  assert.equal(p.current.files.length, 2);
  assert.equal(p.control('preview').hidden, false);
  await p.save('pending', '已手动提交');
  assert.equal(p.control('preview').disabled, true);
  await p.files([p.file('203_译文.lrc', '勿添')]);
  assert.equal(p.rows[1].files.length, 1);
});

test('附件和任务删除均需确认，清空只删除本插件队列，不动本站草稿', async t => {
  const p = setup(t);
  p.local.setItem('ncm-wiki:drafts:v2:100', '保留草稿');
  await p.click('current');
  assert.equal(p.current.title, '当前曲');
  await p.files([p.file('100.srt', '测试')]);
  p.allow = false;
  for (const cmd of ['detach','delete','clear']) await p.click(cmd);
  assert.equal(p.current.files.length, 1);
  assert.equal(p.confirm.length, 3);
  p.allow = true;
  await p.click('detach');
  assert.equal(p.current.files.length, 0);
  await p.add('104');
  await p.click('delete');
  assert.deepEqual(p.rows.map(t => t.id), ['100']);
  await p.click('clear');
  assert.equal(p.local.getItem(KEY), null);
  assert.equal(p.local.getItem('ncm-wiki:drafts:v2:100'), '保留草稿');
});

test('JSON 备份还原附件与历史，CSV 只导出跟踪字段并保护公式、长 ID、逗号和换行', async t => {
  const p = setup(t);
  const longId = '9999999999999999999';
  await p.add(longId + ' 100');
  await p.files([p.file('100_双语.lrc', 'PRIVATE-LYRICS')]);
  p.set('title', '=HYPERLINK(1)');
  await p.save('returned', '+测试,"换行"\n第二行');
  const original = p.rows;
  await p.click('json');
  await p.click('csv');
  const [json, csv] = await Promise.all(p.exports);
  assert.match(json, /PRIVATE-LYRICS/);
  assert.ok(!csv.includes('PRIVATE-LYRICS'));
  assert.ok(csv.includes("'=HYPERLINK(") && csv.includes("'+测试") && csv.includes("'" + longId));
  await p.click('clear');
  await p.files([p.file('备份.json', json)], 'list');
  assert.deepEqual(p.rows, original);
  await p.click('clear');
  await p.files([p.file('跟踪.csv', csv)], 'list');
  assert.equal(p.current.status, 'returned');
  assert.equal(p.current.note, '+测试,"换行"\n第二行');
  assert.equal(p.current.title, '=HYPERLINK(1)');
  assert.equal(p.rows[0].id, longId);
  assert.equal(p.current.files.length, 0);
  await p.files([p.file('备份.json', json)], 'list');
  assert.equal(p.current.files.length, 0);
  assert.match(p.status(), /保留重复项/);
});

test('本地歌单只取歌曲 ID 和标题，屏蔽额外字段，非法清单不部分写入', async t => {
  const p = setup(t);
  const songs = [{ id: 100, name: '<img src=x>', token: 'ignore' }, { id: '202', name: '乙' }, { id: '202' }];
  await p.files([p.file('本地歌单.json', JSON.stringify({ playlist: { tracks: songs } }))], 'list');
  assert.equal(p.rows.length, 2);
  assert.equal(p.current.title, '<img src=x>');
  assert.equal(p.host.querySelector('img'), null);
  assert.ok(!p.local.getItem(KEY).includes('ignore'));
  const snapshot = p.local.getItem(KEY);
  const mismatch = JSON.parse(snapshot);
  mismatch.items[0].files = [{ name: '202.lrc', text: '错歌' }];
  for (const input of [p.file('错误.json', '{'), p.file('错歌.json', JSON.stringify(mismatch)),
    p.file('坏ID.csv', 'ID,标题\n333,甲\n0,乙'), p.file('坏引号.csv', 'ID,标题\n555,"未闭合'),
    p.file('不安全整数.json', '[{"id":1234567890123456789}]'), p.file('资料.wiki.json', '[150]')]) {
    await p.files([input], 'list');
    assert.equal(p.local.getItem(KEY), snapshot);
  }
  await p.files([p.file('清单.csv', 'songId,name\n301,新增')], 'list');
  assert.equal(p.rows.at(-1).title, '新增');
});

test('编辑中出现另一页面的修改时阻止覆盖，重新载入后可以继续处理', async t => {
  const p = setup(t);
  await p.click('current');
  p.set('note', '本页尚未保存');
  const other = JSON.parse(p.local.getItem(KEY));
  other.items[0].note = '另一标签页保存';
  p.local.setItem(KEY, JSON.stringify(other));
  p.w.dispatchEvent(new p.w.StorageEvent('storage', { key: KEY }));
  assert.equal(p.control('note').value, '本页尚未保存');
  await p.click('save');
  assert.equal(p.current.note, '另一标签页保存');
  await p.click('refresh');
  assert.equal(p.control('note').value, '另一标签页保存');
  await p.save('written', '继续处理');
  assert.equal(p.current.note, '继续处理');
});

test('存储配额不足时保留旧记录，可导出待存副本并重试，损坏记录可备份后清空', async t => {
  const p = setup(t);
  await p.click('current');
  const old = p.local.getItem(KEY);
  const proto = p.w.Storage.prototype;
  const write = proto.setItem;
  proto.setItem = () => { throw new p.w.DOMException('quota', 'QuotaExceededError'); };
  await p.add('202');
  assert.equal(p.local.getItem(KEY), old);
  assert.match(p.status(), /尚未保存/);
  await p.click('rescue');
  assert.equal(JSON.parse(await p.exports[0]).items.length, 2);
  proto.setItem = write;
  await p.click('retry');
  assert.equal(p.rows.length, 2);
  p.local.setItem(KEY, '{"broken":true}');
  p.api.refresh();
  assert.match(p.status(), /无法读取/);
  await p.click('json');
  assert.equal(await p.exports[1], '{"broken":true}');
  await p.click('current');
  assert.equal(p.local.getItem(KEY), '{"broken":true}');
  await p.click('clear');
  assert.deepEqual(p.rows, []);
});

test('异步预览期间切歌或销毁，旧按钮不写错歌；重复打开不重复绑定事件', async t => {
  const p = setup(t);
  await p.files([p.file('100.lrc', '旧稿')]);
  let release;
  p.inspect = () => new Promise(resolve => { release = resolve; });
  const old = p.control('preview');
  old.click();
  p.w.history.replaceState({}, '', route('203'));
  release({ text: '旧稿', name: '100.lrc', summary: '通过' });
  await tick();
  assert.equal(p.opened.length, 0);
  p.mount('203');
  old.click();
  p.api.refresh();
  await p.click('current');
  assert.deepEqual(p.rows.map(r => r.id), ['100', '203']);
  assert.equal(p.host.querySelectorAll('.ncm-queue').length, 1);
  assert.equal(p.opened.length, 0);
});

test('拖入文件只交给队列，过滤及翻页操作不触发导入或打开站内页面', async t => {
  const p = setup(t);
  await p.add('101 102 103 104 105 106 107 108 109');
  assert.equal(p.host.querySelectorAll('[data-task]').length, 6);
  await p.click('next');
  assert.equal(p.host.querySelectorAll('[data-task]').length, 3);
  await p.click('prev');
  const drop = new p.w.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [p.file('100.txt', '草稿')] } });
  let leaked = false;
  p.host.addEventListener('drop', () => { leaked = true; });
  p.control('add').dispatchEvent(drop);
  await p.idle();
  assert.ok(drop.defaultPrevented);
  assert.equal(leaked, false);
  assert.equal(p.current.files.length, 1);
  await p.save('returned', '需要修改');
  p.set('filter', 'returned');
  assert.equal(p.host.querySelectorAll('[data-task]').length, 1);
  assert.equal(p.opened.length, 0);
});

test('导入多个本地歌单时只加入曲目，部分曲目只有 trackIds 时也保留，支持插件导出命名', async t => {
  const p = setup(t);
  const lists = [
    { id: 777, songs: [{ id: 100, name: '甲' }, { id: 101, name: '乙' }] },
    { id: 888, playlist: { tracks: [{ id: 101, name: '乙' }], trackIds: [{ id: 101 }, { id: 202 }] } }
  ];
  const backup = new p.w.File([JSON.stringify(lists)], '歌单.json');
  await p.files([backup], 'list');
  assert.deepEqual(p.rows.map(t => t.id), ['100', '101', '202']);
  await p.files([p.file('netease_100_草稿.lrc', '版本一')]);
  assert.equal(p.current.files.length, 1);
  assert.equal(p.current.title, '甲');
});

test('无搜索结果不显示其他曲目详情，未保存备注不能因筛选或批量导入而丢失', async t => {
  const p = setup(t);
  await p.click('current');
  p.set('search', '不存在的曲名');
  assert.ok(p.host.querySelector('.nq-detail').hidden);
  p.set('search', '');
  p.set('note', '需要保留');
  p.set('filter', 'pending');
  assert.equal(p.control('note').value, '需要保留');
  await p.click('discard');
  p.set('filter', 'all');
  let release;
  p.inspect = () => new Promise(resolve => { release = resolve; });
  const action = p.files([p.file('203.lrc', '稿件')]);
  p.set('note', '还未保存');
  release({ name: '203.lrc', text: '稿件', summary: '通过' });
  await action;
  assert.equal(p.rows.length, 1);
  assert.equal(p.control('note').value, '还未保存');
  assert.match(p.status(), /尚未保存/);
});

test('队列常用操作直达，折叠批量栏和备份栏，失败时保留输入，成功后焦点返回入口', async t => {
  const p = setup(t);
  const batch = p.host.querySelector('[aria-controls="nq-batch"]');
  const data = p.host.querySelector('[aria-controls="nq-data"]');
  assert.equal(batch.getAttribute('aria-expanded'), 'false');
  assert.ok(data.hidden);
  assert.ok(p.control('ids').closest('[hidden]'));
  for (const name of ['current', 'pick', 'import']) assert.equal(p.control(name).closest('[hidden]'), null);
  batch.click();
  assert.equal(batch.getAttribute('aria-expanded'), 'true');
  await p.add('100 错误');
  assert.equal(p.control('ids').closest('[hidden]'), null);
  assert.equal(p.control('ids').value, '100 错误');
  await p.add('101 102');
  assert.equal(batch.getAttribute('aria-expanded'), 'false');
  assert.equal(p.host.activeElement, batch);
  assert.ok(!data.hidden);
  assert.ok(p.control('json').closest('[hidden]'));
  data.click();
  assert.equal(data.getAttribute('aria-expanded'), 'true');
  assert.equal(p.control('json').closest('[hidden]'), null);
  assert.ok(p.control('prev').closest('[hidden]'));
  await p.add('103 104 105 106');
  assert.equal(p.control('prev').closest('[hidden]'), null);
  p.local.setItem(KEY, '{');
  data.click();
  p.api.refresh();
  assert.equal(data.getAttribute('aria-expanded'), 'true');
  assert.equal(p.control('json').closest('[hidden]'), null);
});

test('收起备注仍可保存或取消，状态和附件预览保持可见，切换任务收起管理操作', async t => {
  const p = setup(t);
  await p.files([p.file('100.lrc', '稿件'), p.file('101.lrc', '另一首')]);
  const more = p.control('note').closest('details');
  assert.ok(!more.open && more.contains(p.control('detach')) && more.contains(p.control('delete')));
  for (const name of ['status', 'preview']) assert.equal(p.control(name).closest('details,[hidden]'), null);
  assert.ok(p.control('save').closest('[hidden]'));
  more.querySelector('summary').click();
  assert.ok(more.open);
  p.set('note', '待确认译文');
  more.open = false;
  assert.equal(p.control('save').closest('details,[hidden]'), null);
  await p.click('save');
  assert.equal(p.current.note, '待确认译文');
  assert.ok(p.control('discard').closest('[hidden]'));
  p.set('status', 'ready');
  assert.equal(p.control('discard').closest('details,[hidden]'), null);
  await p.click('discard');
  assert.equal(p.control('status').value, 'todo');
  assert.ok(p.control('save').closest('[hidden]'));
  more.open = true;
  p.host.querySelector('[data-task="song:101"]').click();
  assert.ok(!more.open);
  assert.equal(p.host.activeElement.dataset.task, 'song:101');
});
