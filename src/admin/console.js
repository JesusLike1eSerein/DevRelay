'use strict';
const $ = id => document.getElementById(id);
let deviceRecords = [], selectedDevice = null, deviceAction = null;
let tokens = [], editingId = null, revoking = null, toastTimer;
const date = value => value ? new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '未提供';
const text = (id, value) => { $(id).textContent = value; };
const toast = message => {
  clearTimeout(toastTimer); text('toast', message); $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
};
function showLogin(message = '') {
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  tokens = []; deviceRecords = []; $('token-rows').replaceChildren(); $('device-rows').replaceChildren();
  $('app-view').hidden = true; $('login-view').hidden = false; $('boot').hidden = true;
  text('login-error', message);
}
async function api(url, options = {}) {
  const response = await fetch('/admin/api/' + url, { credentials: 'same-origin', cache: 'no-store', ...options,
    headers: { 'Content-Type': 'application/json', 'x-devrelay-console': '1', ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && url !== 'login') showLogin('登录已过期，请重新登录。');
    throw Error(data.error || '请求失败，请稍后重试。');
  }
  return data;
}
async function busy(button, fn) {
  if (button.disabled) return;
  button.disabled = true;
  try { return await fn(); } finally { button.disabled = false; }
}
function el(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}
function dateCell(value, empty = '尚未使用') {
  const cell = el('td', 'date-cell');
  if (!value) { cell.textContent = empty; return cell; }
  const parts = date(value).split(' ');
  cell.append(document.createTextNode(parts[0]), el('span', 'date-time', parts.slice(1).join(' ')));
  return cell;
}
function renderTokens() {
  const query = $('search').value.trim().toLowerCase();
  const status = $('status-filter').value;
  const filtered = tokens.filter(t => (status === 'all' || t.status === status) && (t.owner + ' ' + t.note + ' ' + t.prefix).toLowerCase().includes(query));
  const rows = filtered.map(token => {
    const row = el('tr');
    const owner = el('td');
    owner.append(el('span', 'owner', token.owner), el('span', 'token-prefix', token.prefix + '…'));
    if (token.note) owner.append(el('span', 'token-note', token.note));
    const statusCell = el('td');
    statusCell.append(el('span', 'badge ' + token.status, { active: '有效', expired: '已过期', revoked: '已撤销' }[token.status]));
    const actions = el('td', 'actions-column');
    if (token.status !== 'revoked') {
      const edit = el('button', 'row-action', '修改有效期'); edit.type = 'button'; edit.setAttribute('aria-label', '修改 ' + token.owner + ' 的有效期');
      edit.addEventListener('click', () => openTokenDialog(token));
      const revoke = el('button', 'row-action revoke', '撤销'); revoke.type = 'button'; revoke.setAttribute('aria-label', '撤销 ' + token.owner + ' 的 Token');
      revoke.addEventListener('click', () => {
        revoking = token; text('revoke-detail', '使用人：' + token.owner + ' · ' + token.prefix + '…');
        text('revoke-error', ''); $('revoke-dialog').showModal();
      });
      actions.append(edit, revoke);
    } else actions.textContent = '—';
    row.append(owner, statusCell, dateCell(token.expiresAt), dateCell(token.lastUsedAt), actions);
    return row;
  });
  $('token-rows').replaceChildren(...rows);
  $('empty-state').hidden = tokens.length > 0;
  $('no-results').hidden = tokens.length === 0 || filtered.length > 0;
}

function renderDevices() {
  const query = $('device-search').value.trim().toLowerCase(), status = $('device-filter').value;
  const filtered = deviceRecords.filter(d => (status === 'all' || d.status === status) && [d.id, d.name, d.owner, d.note].join(' ').toLowerCase().includes(query));
  const labels = { pending: '待审批', approved: '已授权', expired: '已到期', disabled: '已禁用', rejected: '已拒绝' };
  $('device-rows').replaceChildren(...filtered.map(device => {
    const row = el('tr'), machine = el('td', 'device-machine'), state = el('td'), times = el('td'), actions = el('td', 'actions-column');
    const id = el('button', 'device-code-button', device.id); id.type = 'button'; id.title = '复制机器码';
    id.addEventListener('click', async () => { try { await navigator.clipboard.writeText(device.id); toast('机器码已复制。'); } catch { toast('机器码：' + device.id); } });
    machine.append(el('span', 'owner', device.name), id, el('span', 'device-meta', [device.owner, device.platform, device.note].filter(Boolean).join(' · ')));
    state.append(el('span', 'badge ' + device.status, labels[device.status] || device.status));
    times.append(el('span', 'device-row-date', '申请 ' + date(device.requestedAt)), el('span', 'device-row-date', device.expiresAt ? '到期 ' + date(device.expiresAt) : '尚未授权'));
    const button = (label, action, destructive = false) => {
      const node = el('button', 'row-action' + (destructive ? ' revoke' : ''), label); node.type = 'button';
      node.setAttribute('aria-label', label + ' ' + device.name);
      node.addEventListener('click', () => {
        selectedDevice = device; deviceAction = action;
        if (['approve', 'expiry'].includes(action)) {
          text('device-dialog-title', action === 'approve' ? '批准设备接入' : '修改设备授权');
          text('device-dialog-name', device.name + ' · ' + device.platform); text('device-dialog-id', device.id);
          $('device-owner').value = device.owner || ''; $('device-note').value = device.note || '';
          $('device-expiry').value = localDateTime(device.expiresAt && Date.parse(device.expiresAt) > Date.now() ? device.expiresAt : Date.now() + 90 * 86400000);
          text('device-error', ''); text('device-submit', action === 'approve' ? '批准接入' : '保存授权'); $('device-dialog').showModal();
        } else {
          text('device-decision-title', action === 'reject' ? '拒绝设备申请？' : '禁用设备？');
          text('device-decision-detail', device.name + ' · ' + device.id); text('device-decision-error', ''); $('device-decision-dialog').showModal();
        }
      }); return node;
    };
    actions.append(button(device.status === 'approved' ? '修改授权' : '批准', device.status === 'approved' ? 'expiry' : 'approve'));
    if (device.status === 'pending') actions.append(button('拒绝', 'reject', true));
    else if (device.status !== 'disabled' && device.status !== 'rejected') actions.append(button('禁用', 'disable', true));
    row.append(machine, state, times, dateCell(device.lastUsedAt || device.lastRequestAt), actions); return row;
  }));
  text('device-total', deviceRecords.length);
  text('pending-device-count', deviceRecords.filter(d => d.status === 'pending').length);
  text('approved-device-count', deviceRecords.filter(d => d.status === 'approved').length);
  text('inactive-device-count', deviceRecords.filter(d => !['pending', 'approved'].includes(d.status)).length);
  $('device-empty').hidden = deviceRecords.length > 0;
  $('device-no-results').hidden = !deviceRecords.length || filtered.length > 0;
}

async function loadOverview() {
  const result = await api('overview');
  tokens = result.tokens; deviceRecords = result.devices || [];
  renderDevices();
  text('token-mode-label', result.tokenAuthEnabled === false ? '认证已关闭' : '认证已开启');
  $('issue-token').disabled = result.tokenAuthEnabled === false;
  const service = result.service;
  text('version', service.version);
  text('release-kind', service.version.includes('-') ? '候选版本' : '正式版本');
  text('build-id', service.buildId || '未提供');
  text('deployed-at', date(service.deployedAt));
  text('source-commit', service.sourceCommit || '未提供');
  text('content-digest', service.contentDigest || '未提供');
  text('started-at', date(service.startedAt));
  text('node-version', service.nodeVersion || '未提供');
  text('source-state', service.sourceDirty === true ? '包含未提交改动' : service.sourceDirty === false ? '已提交源码' : '未提供');
  text('total-count', tokens.length);
  $('legacy-note').hidden = result.tokenAuthEnabled === false;
  text('connection-status', '服务在线');
  renderTokens();
}
function localDateTime(value) {
  const d = new Date(value); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16);
}
function openTokenDialog(token) {
  editingId = token?.id || null; $('token-form').reset();
  $('owner-fields').hidden = Boolean(token); $('token-owner').required = !token;
  text('token-dialog-title', token ? '修改有效期' : '发放个人 Token');
  text('token-dialog-note', token ? '使用人：' + token.owner : '每位使用人同一时间保留一枚有效 Token。');
  text('token-submit', token ? '保存有效期' : '生成 Token');
  text('token-error', '');
  $('token-expiry').value = localDateTime(token && Date.parse(token.expiresAt) > Date.now() ? token.expiresAt : Date.now() + 90 * 86400000);
  $('token-dialog').showModal();
}
$('login-form').addEventListener('submit', event => {
  event.preventDefault();
  busy(event.submitter, async () => {
    text('login-error', '');
    try {
      await api('login', { method: 'POST', body: JSON.stringify({ token: $('admin-key').value }) });
      $('admin-key').value = '';
      await loadOverview(); $('login-view').hidden = true; $('app-view').hidden = false;
    } catch (error) { text('login-error', error.message); }
  });
});
$('refresh').addEventListener('click', () => busy($('refresh'), async () => {
  try { await loadOverview(); toast('已更新服务状态。'); } catch (error) { text('connection-status', '连接中断'); toast(error.message); }
}));
$('logout').addEventListener('click', () => busy($('logout'), async () => {
  try { await api('logout', { method: 'POST', body: '{}' }); showLogin(); } catch (error) { toast(error.message); }
}));
$('issue-token').addEventListener('click', () => openTokenDialog());
$('search').addEventListener('input', renderTokens);
$('status-filter').addEventListener('change', renderTokens);
$('token-form').addEventListener('submit', event => {
  event.preventDefault();
  busy($('token-submit'), async () => {
    text('token-error', '');
    try {
      const expiresAt = new Date($('token-expiry').value).toISOString();
      const result = await api(editingId ? 'tokens/' + editingId : 'tokens', { method: editingId ? 'PATCH' : 'POST', body: JSON.stringify(editingId ? { expiresAt } : { owner: $('token-owner').value, note: $('token-note').value, expiresAt }) });
      $('token-dialog').close();
      if (result.secret) { $('new-secret').value = result.secret; text('copy-secret', '复制'); $('secret-dialog').showModal(); }
      else toast('有效期已更新。');
      try { await loadOverview(); } catch (error) { toast('操作已成功，列表刷新失败：' + error.message); }
    } catch (error) { text('token-error', error.message); }
  });
});
$('copy-secret').addEventListener('click', async () => {
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText($('new-secret').value);
    else { $('new-secret').focus(); $('new-secret').select(); if (!document.execCommand('copy')) throw Error('copy'); }
    text('copy-secret', '已复制');
  } catch { $('new-secret').focus(); $('new-secret').select(); toast('请手动复制已选中的 Token。'); }
});
$('secret-dialog').addEventListener('close', () => { $('new-secret').value = ''; });
$('confirm-revoke').addEventListener('click', () => busy($('confirm-revoke'), async () => {
  try {
    await api('tokens/' + revoking.id, { method: 'DELETE' }); $('revoke-dialog').close(); toast('Token 已撤销。');
    try { await loadOverview(); } catch (error) { toast('撤销已成功，列表刷新失败：' + error.message); }
  } catch (error) { text('revoke-error', error.message); }
}));

$('device-search').addEventListener('input', renderDevices);
$('device-filter').addEventListener('change', renderDevices);
$('device-form').addEventListener('submit', event => {
  event.preventDefault(); busy($('device-submit'), async () => {
    text('device-error', '');
    try {
      await api('devices/' + selectedDevice.id, { method: 'PATCH', body: JSON.stringify({ action: deviceAction, owner: $('device-owner').value, note: $('device-note').value, expiresAt: new Date($('device-expiry').value).toISOString() }) });
      $('device-dialog').close(); toast('设备授权已保存，开发者可重新连接 MCP。');
      try { await loadOverview(); } catch (error) { toast('操作已成功，列表刷新失败：' + error.message); }
    } catch (error) { text('device-error', error.message); }
  });
});
$('device-decision-confirm').addEventListener('click', () => busy($('device-decision-confirm'), async () => {
  text('device-decision-error', '');
  try {
    await api('devices/' + selectedDevice.id, { method: 'PATCH', body: JSON.stringify({ action: deviceAction }) });
    $('device-decision-dialog').close(); toast(deviceAction === 'reject' ? '申请已拒绝。' : '设备已禁用。');
    try { await loadOverview(); } catch (error) { toast('操作已成功，列表刷新失败：' + error.message); }
  } catch (error) { text('device-decision-error', error.message); }
}));

for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => $(button.dataset.close).close());
(async () => {
  try {
    const state = await api('session');
    if (!state.configured) { showLogin('管理功能尚未配置，请联系服务器维护人员。'); $('login-form').querySelector('button').disabled = true; return; }
    if (state.authenticated) { await loadOverview(); $('boot').hidden = true; $('app-view').hidden = false; }
    else showLogin();
  } catch (error) { showLogin(error.message); }
})();
