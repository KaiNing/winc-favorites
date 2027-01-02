'use strict';

// 收藏夹（kainning.favorites）code 插件主进程。
// 与 Winc 通过 stdin/stdout 上的 JSON-RPC 2.0（Content-Length 帧）通信，
// 在侧边栏视图 / 文件树下方 section 中绘制收藏树（支持自定义分组与名称）。

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PAGE_ID = 'favorites';
const SECTION_PAGE_ID = 'favorites-section';
const TREE_ID = 'favs';
const GROUP_PREFIX = 'group:';
const ITEM_PREFIX = 'item:';

const BTN_ADD_CURRENT = 'btn-add-current';
const BTN_ADD_PATH = 'btn-add-path';
const BTN_ADD_GROUP = 'btn-add-group';
const BTN_EDIT = 'btn-edit';
const BTN_REMOVE = 'btn-remove';

const F_NAME = 'f-name';
const F_PATH = 'f-path';
const F_GROUP = 'f-group';
const F_OK = 'f-ok';
const F_CANCEL = 'f-cancel';

const state = {
  settings: {},
  pages: new Set(),
  selected: null, // 'item:<路径>' | 'group:<分组名>' | null
  form: null, // { mode: 'add' | 'edit' | 'group', ... } | null
  dataError: null, // 收藏数据文件读取/解析失败时的说明；非空时禁止写入
};

// ---------- 数据文件：%APPDATA%\winc\favorites.json ----------
// 新格式：{ "groups": [{ "name": "分组", "items": [{ "name": "", "path": "..." }] }], "items": [{ "name": "", "path": "..." }] }
// 兼容旧格式：{ "favorites": ["路径", ...] }

function dataFile() {
  // ponytail: WINC_FAVORITES_DATA 只给冒烟测试隔离用，正式使用走 %APPDATA%\winc\favorites.json
  if (process.env.WINC_FAVORITES_DATA) return process.env.WINC_FAVORITES_DATA;
  const base = process.env.APPDATA || path.join(process.env.USERPROFILE || '.', 'AppData', 'Roaming');
  return path.join(base, 'winc', 'favorites.json');
}

function samePath(a, b) {
  return a.toLowerCase() === b.toLowerCase();
}

function stripQuotes(s) {
  return String(s == null ? '' : s).trim().replace(/^["']+|["']+$/g, '');
}

function setDataError(message) {
  const full = `${message}（${dataFile()}）`;
  const isNew = state.dataError !== full;
  state.dataError = full;
  if (isNew) {
    notify(`收藏数据文件读取失败，已禁止写入以免覆盖原文件：${full}。请修复后重启 Winc。`);
  }
}

function loadData() {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(dataFile(), 'utf8'));
  } catch (err) {
    // 文件不存在 = 首次使用（空收藏可以正常保存）；
    // 其它错误（JSON 损坏、权限等）必须暴露给用户，不能当空列表否则下次保存会覆盖整个文件
    if (err && err.code === 'ENOENT') {
      state.dataError = null;
      return { groups: [], items: [] };
    }
    setDataError(`读取/解析失败：${(err && err.message) || err}`);
    return { groups: [], items: [] };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    setDataError('格式无效（顶层应为 JSON 对象）');
    return { groups: [], items: [] };
  }
  state.dataError = null;
  const data = { groups: [], items: [] };
  const seen = new Set();
  const normItem = (it) => {
    const p = typeof it === 'string' ? it : it && typeof it.path === 'string' ? it.path : '';
    if (!p) return null;
    const np = path.normalize(p);
    const key = np.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    return { name: it && typeof it.name === 'string' ? it.name : '', path: np };
  };
  if (raw && Array.isArray(raw.groups)) {
    for (const g of raw.groups) {
      if (!g || typeof g.name !== 'string' || !g.name) continue;
      const items = [];
      if (Array.isArray(g.items)) {
        for (const it of g.items) {
          const n = normItem(it);
          if (n) items.push(n);
        }
      }
      data.groups.push({ name: g.name, items });
    }
  }
  if (raw && Array.isArray(raw.items)) {
    for (const it of raw.items) {
      const n = normItem(it);
      if (n) data.items.push(n);
    }
  }
  if (raw && Array.isArray(raw.favorites)) {
    for (const it of raw.favorites) {
      const n = normItem(it);
      if (n) data.items.push(n);
    }
  }
  return data;
}

function saveData(data) {
  if (state.dataError) {
    notify(`收藏数据读取失败，已取消保存：${state.dataError}`);
    return false;
  }
  const file = dataFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const out = {
    groups: data.groups.map((g) => ({
      name: g.name,
      items: g.items.map((it) => ({ name: it.name || '', path: it.path })),
    })),
    items: data.items.map((it) => ({ name: it.name || '', path: it.path })),
  };
  fs.writeFileSync(tmp, JSON.stringify(out, null, 4), 'utf8');
  fs.renameSync(tmp, file);
}

function statSafe(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

// 返回 { item, list, index, group } 或 null；group 为 null 表示未分组
function findItem(data, rawPath) {
  const norm = path.normalize(stripQuotes(rawPath));
  for (const g of data.groups) {
    const idx = g.items.findIndex((it) => samePath(it.path, norm));
    if (idx >= 0) return { item: g.items[idx], list: g.items, index: idx, group: g };
  }
  const idx = data.items.findIndex((it) => samePath(it.path, norm));
  if (idx >= 0) return { item: data.items[idx], list: data.items, index: idx, group: null };
  return null;
}

function itemId(p) {
  return ITEM_PREFIX + p;
}

function groupId(name) {
  return GROUP_PREFIX + name;
}

// ---------- 协议收发 ----------

let buffer = Buffer.alloc(0);
let nextRequestId = 1;
const pending = new Map();

function debugLog(text) {
  try {
    const dir = process.env.TEMP || process.env.TMP || path.dirname(dataFile());
    fs.appendFileSync(path.join(dir, 'kainning-favorites.log'), `${new Date().toISOString()} ${text}\n`);
  } catch {
    // 日志失败不影响功能
  }
}

function writeMessage(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function send(method, params) {
  writeMessage({ jsonrpc: '2.0', method, params });
}

function notify(message) {
  send('winc/notify', { message });
}

function hostRequest(method, params, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const id = nextRequestId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve(null);
    }, timeoutMs);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error) {
        debugLog(`${method} 被拒绝: ${JSON.stringify(msg.error)}`);
        resolve(null);
      } else {
        resolve(msg.result === undefined ? null : msg.result);
      }
    });
    writeMessage({ jsonrpc: '2.0', id, method, params });
  });
}

function feed(chunk) {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    let headEnd = buffer.indexOf('\r\n\r\n');
    let sepLen = 4;
    if (headEnd < 0) {
      headEnd = buffer.indexOf('\n\n');
      sepLen = 2;
    }
    if (headEnd < 0) return;
    const head = buffer.slice(0, headEnd).toString('ascii');
    const match = /content-length\s*:\s*(\d+)/i.exec(head);
    const bodyStart = headEnd + sepLen;
    if (!match) {
      buffer = buffer.slice(bodyStart);
      continue;
    }
    const length = Number(match[1]);
    if (buffer.length < bodyStart + length) return;
    const body = buffer.slice(bodyStart, bodyStart + length).toString('utf8');
    buffer = buffer.slice(bodyStart + length);
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      continue;
    }
    try {
      handle(msg);
    } catch (err) {
      debugLog(`处理消息失败: ${(err && err.stack) || err}`);
    }
  }
}

// ---------- 渲染 ----------

function buildItemNode(it) {
  const st = statSafe(it.path);
  const base = path.basename(it.path) || it.path;
  const text = it.name || base;
  if (st && st.isDirectory()) {
    return { id: itemId(it.path), text, detail: it.path, icon: 'winc:folder' };
  }
  if (st) {
    return { id: itemId(it.path), text, detail: it.path, file: base };
  }
  return { id: itemId(it.path), text, detail: `${it.path}（不存在）`, file: base, mark: 'deleted', ignored: true };
}

function buildTreeItems(data) {
  const items = [];
  for (const g of data.groups) {
    items.push({
      id: groupId(g.name),
      text: `${g.name} (${g.items.length})`,
      icon: 'winc:folder',
      expanded: true,
      items: g.items.map(buildItemNode),
    });
  }
  for (const it of data.items) items.push(buildItemNode(it));
  return items;
}

function inTree(data, id) {
  if (typeof id !== 'string' || !id) return false;
  if (id.startsWith(GROUP_PREFIX)) return data.groups.some((g) => g.name === id.slice(GROUP_PREFIX.length));
  if (id.startsWith(ITEM_PREFIX)) return !!findItem(data, id.slice(ITEM_PREFIX.length));
  return false;
}

function buildPageNodes() {
  const data = loadData();
  const treeItems = buildTreeItems(data);
  const hasSel = inTree(data, state.selected);

  const nodes = [
    {
      type: 'box',
      direction: 'row',
      children: [
        { type: 'button', id: BTN_ADD_CURRENT, text: '当前文件', icon: 'icons/star-add.svg', tooltip: '把当前编辑的文件加入收藏（加到选中的分组）' },
        { type: 'button', id: BTN_ADD_PATH, text: '路径…', icon: 'winc:add', tooltip: '填写名称、路径和分组后加入收藏' },
        { type: 'button', id: BTN_ADD_GROUP, text: '分组…', icon: 'winc:folder', tooltip: '新建分组' },
      ],
    },
    {
      type: 'box',
      direction: 'row',
      children: [
        { type: 'button', id: BTN_EDIT, text: '编辑', disabled: !hasSel, tooltip: '编辑选中的收藏项，或重命名选中的分组' },
        { type: 'button', id: BTN_REMOVE, text: '删除', icon: 'winc:delete', disabled: !hasSel, tooltip: '删除选中的收藏项或分组' },
      ],
    },
  ];

  if (state.dataError) {
    nodes.push({
      type: 'text',
      tone: 'error',
      text: `收藏数据读取失败，已禁止写入以免覆盖原文件：${state.dataError}。请修复该文件后重启 Winc 或重新打开本面板。`,
    });
  } else if (treeItems.length) {
    nodes.push({ type: 'tree', id: TREE_ID, items: treeItems, selected: hasSel ? state.selected : null });
  } else {
    nodes.push({
      type: 'text',
      muted: true,
      text: '还没有收藏项。点「路径…」添加文件或文件夹，或点「分组…」新建分组。',
    });
  }
  return nodes;
}

function buildFormNodes() {
  const f = state.form;
  const row = {
    type: 'box',
    direction: 'row',
    children: [
      { type: 'button', id: F_OK, text: '确定', primary: true },
      { type: 'button', id: F_CANCEL, text: '取消' },
    ],
  };
  if (f.mode === 'group') {
    return [
      { type: 'heading', text: f.origName ? '重命名分组' : '新建分组' },
      { type: 'input', id: F_NAME, label: '分组名', value: f.name, placeholder: '输入分组名称' },
      row,
    ];
  }
  const data = loadData();
  const options = ['（不分组）', ...data.groups.map((g) => g.name)];
  return [
    { type: 'heading', text: f.mode === 'edit' ? '编辑收藏' : '添加收藏' },
    { type: 'input', id: F_NAME, label: '名称', value: f.name, placeholder: '显示名称，留空则用文件名' },
    { type: 'input', id: F_PATH, label: '路径', value: f.path, placeholder: '文件或文件夹的绝对路径' },
    { type: 'select', id: F_GROUP, label: '分组', options, value: f.groupIndex },
    row,
  ];
}

function renderAll() {
  if (!state.pages.size) return;
  const nodes = state.form ? buildFormNodes() : buildPageNodes();
  for (const page of state.pages) {
    send('winc/render', { page, nodes });
  }
}

// ---------- 收藏操作 ----------

function targetGroupForSelection(data) {
  const sel = state.selected;
  if (!sel) return null;
  if (sel.startsWith(GROUP_PREFIX)) {
    return data.groups.find((g) => g.name === sel.slice(GROUP_PREFIX.length)) || null;
  }
  if (sel.startsWith(ITEM_PREFIX)) {
    const found = findItem(data, sel.slice(ITEM_PREFIX.length));
    return found ? found.group : null;
  }
  return null;
}

function addFavorite(rawPath, groupName) {
  const p = stripQuotes(rawPath);
  if (!p) return;
  if (!path.isAbsolute(p)) {
    notify(`不是绝对路径，无法收藏：${p}`);
    return;
  }
  const norm = path.normalize(p);
  const data = loadData();
  if (findItem(data, norm)) {
    notify(`已在收藏夹中：${norm}`);
    return;
  }
  let target = null;
  if (groupName) target = data.groups.find((g) => g.name === groupName) || null;
  else target = targetGroupForSelection(data);
  const exists = !!statSafe(norm);
  (target ? target.items : data.items).push({ name: '', path: norm });
  saveData(data);
  notify(`${exists ? '已添加到收藏夹' : '已添加到收藏夹（路径当前不存在）'}${target ? `（分组：${target.name}）` : ''}：${norm}`);
  renderAll();
}

function removeFavoriteByPath(rawPath) {
  const p = stripQuotes(rawPath);
  if (!p) return;
  const data = loadData();
  const found = findItem(data, p);
  if (!found) {
    notify(`收藏夹中没有该项：${path.normalize(p)}`);
    return;
  }
  found.list.splice(found.index, 1);
  saveData(data);
  if (state.selected === itemId(found.item.path)) state.selected = null;
  notify(`已从收藏夹移除：${found.item.path}`);
  renderAll();
}

function removeSelected() {
  const sel = state.selected;
  if (!sel) {
    notify('请先在收藏列表中选中要删除的项目。');
    return;
  }
  if (sel.startsWith(GROUP_PREFIX)) {
    const name = sel.slice(GROUP_PREFIX.length);
    const data = loadData();
    const idx = data.groups.findIndex((g) => g.name === name);
    if (idx < 0) {
      notify('选中的分组已不存在。');
      return;
    }
    const g = data.groups[idx];
    const moved = g.items.length;
    data.groups.splice(idx, 1);
    for (const it of g.items) data.items.push(it);
    saveData(data);
    state.selected = null;
    notify(moved ? `已删除分组「${name}」，其中 ${moved} 项移到未分组` : `已删除分组：${name}`);
    renderAll();
    return;
  }
  if (sel.startsWith(ITEM_PREFIX)) removeFavoriteByPath(sel.slice(ITEM_PREFIX.length));
}

function openInExplorer(p) {
  try {
    const child = spawn('explorer.exe', [p], { detached: true, stdio: 'ignore' });
    child.on('error', (err) => {
      debugLog(`explorer 启动失败: ${err.message}`);
      notify(`无法用资源管理器打开：${err.message}`);
    });
    child.unref();
  } catch (err) {
    debugLog(`explorer 启动异常: ${err.message}`);
    notify(`无法用资源管理器打开：${err.message}`);
  }
}

function openFavorite(rawPath) {
  const p = stripQuotes(rawPath);
  const st = statSafe(p);
  if (!st) {
    notify(`路径不存在：${p}`);
    return;
  }
  if (st.isDirectory()) {
    if (state.settings.folderOpenWith === 'winc') {
      hostRequest('winc/openFolder', { path: p, newWindow: false }).then((reply) => {
        if (reply === null) debugLog(`winc/openFolder 未成功: ${p}`);
      });
    } else {
      openInExplorer(p);
    }
    return;
  }
  // winc/openFile 是通知：Winc 打开文本编辑器（需要 file 权限）
  send('winc/openFile', { path: p });
}

async function addCurrentFile() {
  const editor = await hostRequest('winc/getEditor', { text: false });
  const p = editor && typeof editor.path === 'string' ? editor.path : '';
  if (!p) {
    notify('没有可收藏的文件：请先在编辑器中打开一个文件。');
    return;
  }
  addFavorite(p);
}

// ---------- 表单 ----------

function openAddForm() {
  const data = loadData();
  const target = targetGroupForSelection(data);
  const groupIndex = target ? data.groups.indexOf(target) + 1 : 0;
  state.form = { mode: 'add', name: '', path: '', groupIndex };
  renderAll();
}

function openEditForm() {
  const sel = state.selected;
  if (!sel) {
    notify('请先在收藏列表中选中一个项目。');
    return;
  }
  const data = loadData();
  if (sel.startsWith(GROUP_PREFIX)) {
    const name = sel.slice(GROUP_PREFIX.length);
    if (!data.groups.some((g) => g.name === name)) {
      notify('选中的分组已不存在。');
      return;
    }
    state.form = { mode: 'group', origName: name, name };
    renderAll();
    return;
  }
  if (sel.startsWith(ITEM_PREFIX)) {
    const found = findItem(data, sel.slice(ITEM_PREFIX.length));
    if (!found) {
      notify('选中的收藏项已不存在。');
      return;
    }
    const groupIndex = found.group ? data.groups.indexOf(found.group) + 1 : 0;
    state.form = {
      mode: 'edit',
      origPath: found.item.path,
      name: found.item.name || '',
      path: found.item.path,
      groupIndex,
    };
    renderAll();
  }
}

function submitForm() {
  const f = state.form;
  if (!f) return;

  if (f.mode === 'group') {
    const name = f.name.trim();
    if (!name) {
      notify('分组名不能为空。');
      return;
    }
    const data = loadData();
    if (data.groups.some((g) => g.name === name && g.name !== f.origName)) {
      notify(`分组已存在：${name}`);
      return;
    }
    if (f.origName) {
      const g = data.groups.find((g) => g.name === f.origName);
      if (!g) {
        notify(`分组不存在：${f.origName}`);
        state.form = null;
        renderAll();
        return;
      }
      g.name = name;
      saveData(data);
      if (state.selected === groupId(f.origName)) state.selected = groupId(name);
      notify(`已重命名分组：${name}`);
    } else {
      data.groups.push({ name, items: [] });
      saveData(data);
      notify(`已新建分组：${name}`);
    }
    state.form = null;
    renderAll();
    return;
  }

  const rawPath = stripQuotes(f.path);
  if (!rawPath) {
    notify('路径不能为空。');
    return;
  }
  if (!path.isAbsolute(rawPath)) {
    notify(`不是绝对路径：${rawPath}`);
    return;
  }
  const norm = path.normalize(rawPath);
  const name = f.name.trim();
  const data = loadData();
  const groupIndex = Math.min(Math.max(0, Number(f.groupIndex) | 0), data.groups.length);
  const targetGroup = groupIndex === 0 ? null : data.groups[groupIndex - 1];
  const target = targetGroup ? targetGroup.items : data.items;

  if (f.mode === 'add') {
    if (findItem(data, norm)) {
      notify(`已在收藏夹中：${norm}`);
      return;
    }
    target.push({ name, path: norm });
    saveData(data);
    notify(`已添加到收藏夹${targetGroup ? `（分组：${targetGroup.name}）` : ''}：${norm}`);
    state.form = null;
    renderAll();
    return;
  }

  // 编辑
  const orig = findItem(data, f.origPath);
  if (!orig) {
    notify(`收藏项已不存在：${f.origPath}`);
    state.form = null;
    renderAll();
    return;
  }
  const conflict = findItem(data, norm);
  if (conflict && !samePath(orig.item.path, norm)) {
    notify(`已在收藏夹中：${norm}`);
    return;
  }
  orig.list.splice(orig.index, 1);
  target.push({ name, path: norm });
  saveData(data);
  if (state.selected === itemId(orig.item.path)) state.selected = itemId(norm);
  notify(`已更新收藏：${norm}`);
  state.form = null;
  renderAll();
}

// ---------- 事件处理 ----------

async function handleClick(params) {
  if (params.page !== PAGE_ID && params.page !== SECTION_PAGE_ID) return;
  const id = params.id;

  if (state.form) {
    if (id === F_OK) submitForm();
    else if (id === F_CANCEL) {
      state.form = null;
      renderAll();
    }
    return;
  }

  if (id === TREE_ID) {
    const item = params.item;
    if (typeof item !== 'string' || !item) return;
    if (item.startsWith(GROUP_PREFIX)) return; // 分组行只做展开/折叠
    if (item.startsWith(ITEM_PREFIX)) openFavorite(item.slice(ITEM_PREFIX.length));
    return;
  }

  switch (id) {
    case BTN_ADD_CURRENT:
      await addCurrentFile();
      return;
    case BTN_ADD_PATH:
      openAddForm();
      return;
    case BTN_ADD_GROUP:
      state.form = { mode: 'group', origName: '', name: '' };
      renderAll();
      return;
    case BTN_EDIT:
      openEditForm();
      return;
    case BTN_REMOVE:
      removeSelected();
      return;
    default:
      return;
  }
}

function handleInput(params) {
  if (params.page !== PAGE_ID && params.page !== SECTION_PAGE_ID) return;
  if (!state.form) return;
  const value = params.value !== undefined ? params.value : params.text;
  if (typeof value !== 'string') return;
  if (params.id === F_NAME) state.form.name = value;
  else if (params.id === F_PATH) state.form.path = value;
}

function handleChange(params) {
  if (params.page !== PAGE_ID && params.page !== SECTION_PAGE_ID) return;
  if (state.form) {
    if (params.id === F_GROUP && params.property === 'value') {
      state.form.groupIndex = typeof params.value === 'number' ? params.value : 0;
    }
    return;
  }
  if (params.id !== TREE_ID || params.property !== 'selected') return;
  const next = typeof params.value === 'string' && params.value ? params.value : null;
  if (next === state.selected) return;
  state.selected = next;
  renderAll();
}

function collectPaths(context) {
  const out = [];
  if (Array.isArray(context.paths)) {
    for (const p of context.paths) if (typeof p === 'string' && p.trim()) out.push(p);
  }
  if (typeof context.path === 'string' && context.path.trim()) out.push(context.path);
  return out;
}

function handleAction(params) {
  const action = params.action;
  const paths = collectPaths(params.context || {});
  if (action === 'add') {
    if (!paths.length) {
      notify('没有可收藏的路径。');
      return;
    }
    for (const p of paths) addFavorite(p);
  } else if (action === 'remove') {
    if (!paths.length) {
      notify('没有可移除的路径。');
      return;
    }
    for (const p of paths) removeFavoriteByPath(p);
  }
}

function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.id !== undefined && msg.method === undefined) {
    const cb = pending.get(msg.id);
    if (cb) {
      pending.delete(msg.id);
      cb(msg);
    }
    return;
  }
  const params = msg.params || {};
  switch (msg.method) {
    case 'winc/initialize':
    case 'winc/settingsChanged':
      if (params.settings && typeof params.settings === 'object') state.settings = params.settings;
      if (msg.method === 'winc/settingsChanged') renderAll();
      break;
    case 'winc/pageOpened':
      if (typeof params.page === 'string') {
        state.pages.add(params.page);
        renderAll();
      }
      break;
    case 'winc/pageClosed':
      if (typeof params.page === 'string') state.pages.delete(params.page);
      break;
    case 'winc/click':
      handleClick(params).catch((err) => debugLog(`click 处理失败: ${(err && err.stack) || err}`));
      break;
    case 'winc/input':
      handleInput(params);
      break;
    case 'winc/change':
      handleChange(params);
      break;
    case 'winc/action':
      handleAction(params);
      break;
    case 'winc/exit':
      process.exit(0);
      break;
    default:
      break;
  }
}

// ---------- 启动 ----------

process.stdin.on('data', feed);
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
