/* Contas, permissões por papel e auditoria. Carregado antes de app.js. */
/* global $, esc, heading, notify, badge, currentUser, storageMode */
/* exported readOnly, pageAllowed, applyPermissions, usersPage, auditPage, accountPage */
'use strict';

const ROLE_LABELS = {
  Administrador: 'Acesso completo, inclusive configurações, contas e auditoria.',
  Assistente: 'Cadastra funcionários e FPs e monta escalas. Não altera configurações nem contas.',
  Visualização: 'Consulta as informações sem alterar nada.'
};

/* Ações que alteram dados: escondidas e bloqueadas para o perfil Visualização. */
const EDIT_SELECTOR = [
  '[data-action="add-extra"]', '[data-action="clear-employees"]', '[data-action="clear-schedules"]', '[data-action="clear-unused-fps"]',
  '[data-action="confirm-schedule"]', '[data-action="new-employee"]', '[data-action="new-fp"]', '[data-action="reset-settings"]',
  '[data-action="save-draft"]', '[data-archive-fp]', '[data-delete-fp]', '[data-duplicate-fp]', '[data-edit-fp]', '[data-edit]',
  '[data-history-status]', '[data-remove-extra]', '[data-remove-sector]', '[data-remove-shift]', '[data-toggle-presence]'
].join(',');

const isAdmin = () => currentUser?.role === 'Administrador';
const canEdit = () => ['Administrador', 'Assistente'].includes(currentUser?.role);
/* Somente leitura vale quando os dados vêm do banco; o rascunho local é sempre editável. */
const readOnly = () => storageMode === 'sql' && !canEdit();

const ADMIN_PAGES = new Set(['settings', 'users', 'audit']);
const pageAllowed = id => !ADMIN_PAGES.has(id) || isAdmin();

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : parts[0]?.[1] || '')).toUpperCase();
}

function showCurrentUser() {
  const avatar = document.querySelector('.topbar-right .avatar');
  if (!avatar || !currentUser) return;
  avatar.textContent = initials(currentUser.displayName);
  avatar.title = `${currentUser.displayName} · ${currentUser.role}`;
  avatar.setAttribute('aria-label', avatar.title);
}

/* Aplicada após cada renderização de página. */
function applyPermissions() {
  showCurrentUser();
  document.body.classList.toggle('read-only', readOnly());
  if (!readOnly()) return;
  const status = $('#storageStatus');
  if (status) status.textContent = 'Somente leitura · seu perfil consulta os dados sem alterá-los.';
  document.querySelectorAll(EDIT_SELECTOR).forEach(el => { el.hidden = true; });
  document.querySelectorAll('#app form input:not([type=search]), #app form select, #app form textarea').forEach(el => { el.disabled = true; });
  document.querySelectorAll('#app form button[type=submit], #app form button:not([type])').forEach(el => { el.hidden = true; });
}

/* Bloqueio na captura: vale mesmo se algum botão de edição continuar visível. */
document.addEventListener('click', e => {
  if (!readOnly()) return;
  const target = e.target.closest(EDIT_SELECTOR);
  if (!target) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  notify('Seu perfil é somente leitura.');
}, true);

async function api(path, options = {}) {
  const response = await fetch(path, { cache: 'no-store', headers: options.body ? { 'Content-Type': 'application/json' } : {}, ...options, body: options.body ? JSON.stringify(options.body) : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Não foi possível concluir a operação.');
  return data;
}

const dateTime = value => value ? new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—';

/* ---------- Usuários (Administrador) ---------- */

async function usersPage() {
  $('#app').innerHTML = heading('ADMINISTRAÇÃO', 'Usuários', 'Contas de acesso e seus papéis. Cada pessoa entra com o próprio usuário e senha.') +
    '<div class="card" id="usersCard"><p class="helper">Carregando contas…</p></div>' +
    `<section class="card settings-card account-form"><h2>Nova conta</h2><form id="newUserForm" class="form-grid two">
      <label class="field">Nome<input name="displayName" required minlength="2" maxlength="80" placeholder="Nome e sobrenome"></label>
      <label class="field">Usuário<input name="username" required pattern="[a-z0-9._\\-]{3,40}" maxlength="40" autocomplete="off" placeholder="ex.: ana.souza"></label>
      <label class="field">Papel<select name="role">${Object.keys(ROLE_LABELS).map(r => `<option ${r === 'Assistente' ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>
      <label class="field">Senha inicial<input name="password" type="password" required minlength="10" autocomplete="new-password" placeholder="Mínimo de 10 caracteres"></label>
      <p class="helper">${Object.entries(ROLE_LABELS).map(([r, d]) => `<strong>${esc(r)}:</strong> ${esc(d)}`).join('<br>')}</p>
      <div class="actions"><button class="button primary" type="submit">Criar conta</button></div>
    </form></section>`;
  $('#newUserForm').addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.currentTarget, data = Object.fromEntries(new FormData(form));
    try {
      await api('/api/users.js', { method: 'POST', body: { ...data, username: data.username.trim().toLowerCase() } });
      notify(`Conta ${data.username} criada. Informe a senha inicial à pessoa por um canal seguro.`);
      usersPage();
    } catch (error) { notify(error.message); }
  });
  try {
    const { users } = await api('/api/users.js');
    $('#usersCard').innerHTML = `<div class="table-scroll"><table class="data-table"><thead><tr><th>NOME</th><th>USUÁRIO</th><th>PAPEL</th><th>SITUAÇÃO</th><th>ÚLTIMO ACESSO</th><th></th></tr></thead><tbody>${users.map(u => `<tr>
      <td>${esc(u.displayName)}${u.id === currentUser.id ? ' <small>(você)</small>' : ''}</td><td>${esc(u.username)}</td>
      <td><select data-user-role="${esc(u.id)}" aria-label="Papel de ${esc(u.displayName)}">${Object.keys(ROLE_LABELS).map(r => `<option ${r === u.role ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></td>
      <td>${u.active ? badge('Ativa', 'green') : badge('Desativada', 'gray')}</td><td>${esc(dateTime(u.lastLoginAt))}</td>
      <td class="row-actions"><button class="button small" data-user-password="${esc(u.id)}">Redefinir senha</button><button class="button small ${u.active ? 'danger' : ''}" data-user-active="${esc(u.id)}" data-active="${u.active}">${u.active ? 'Desativar' : 'Reativar'}</button></td>
    </tr>`).join('')}</tbody></table></div>`;
    const byId = new Map(users.map(u => [u.id, u]));
    const update = async (id, body, message) => {
      try { await api('/api/users.js', { method: 'PATCH', body: { id, ...body } }); notify(message); } catch (error) { notify(error.message); }
      usersPage();
    };
    document.querySelectorAll('[data-user-role]').forEach(select => select.addEventListener('change', () => {
      const u = byId.get(select.dataset.userRole);
      update(u.id, { role: select.value }, `${u.displayName} agora é ${select.value}. As sessões abertas dessa conta foram encerradas.`);
    }));
    document.querySelectorAll('[data-user-active]').forEach(button => button.addEventListener('click', () => {
      const u = byId.get(button.dataset.userActive), active = button.dataset.active !== 'true';
      update(u.id, { active }, active ? `${u.displayName} foi reativada.` : `${u.displayName} foi desativada e desconectada.`);
    }));
    document.querySelectorAll('[data-user-password]').forEach(button => button.addEventListener('click', () => resetPassword(byId.get(button.dataset.userPassword), update)));
  } catch (error) {
    $('#usersCard').innerHTML = `<div class="empty-state">${esc(error.message)}</div>`;
  }
}

function resetPassword(user, update) {
  const dialog = $('#accountDialog');
  dialog.innerHTML = `<form id="resetPasswordForm"><div class="dialog-head"><h2 id="accountDialogTitle">Redefinir senha</h2><button type="button" class="icon-button" data-close="accountDialog" aria-label="Fechar">×</button></div>
    <div class="dialog-body"><p>Nova senha para <strong>${esc(user.displayName)}</strong> (${esc(user.username)}). As sessões abertas dessa conta serão encerradas.</p>
    <label class="field">Nova senha<input name="password" type="password" required minlength="10" autocomplete="new-password"></label></div>
    <div class="dialog-foot"><button type="button" class="button" data-close="accountDialog">Cancelar</button><button type="submit" class="button primary">Redefinir</button></div></form>`;
  dialog.showModal();
  $('#resetPasswordForm').addEventListener('submit', e => {
    e.preventDefault();
    const password = new FormData(e.currentTarget).get('password');
    dialog.close();
    update(user.id, { password }, `Senha de ${user.displayName} redefinida.`);
  });
}

/* ---------- Auditoria (Administrador) ---------- */

const AUDIT_ACTIONS = {
  login: 'Entrada', logout: 'Saída', 'password.change': 'Troca de senha', 'user.create': 'Conta criada',
  'user.update': 'Conta alterada', 'state.save': 'Dados alterados', 'schedules.clear': 'Escalas apagadas'
};

async function auditPage() {
  $('#app').innerHTML = heading('RASTREABILIDADE', 'Auditoria', 'Quem alterou o quê e quando. Os registros não podem ser editados pelo aplicativo.') +
    '<div class="card history-filters"><label class="field">Buscar<input id="auditSearch" type="search" placeholder="Pessoa, ação ou detalhe"></label></div><div class="card" id="auditCard"><p class="helper">Carregando registros…</p></div>';
  try {
    const { entries } = await api('/api/audit.js?limit=300');
    const details = entry => Object.entries(entry.details || {}).filter(([k]) => ['employees', 'fps', 'schedules'].includes(k))
      .map(([, c]) => [...c.added.map(x => `+ ${x}`), ...c.changed.map(x => `~ ${x}`), ...c.removed.map(x => `− ${x}`)].join(', ')).filter(Boolean).join(' · ');
    const draw = () => {
      const q = $('#auditSearch').value.toLocaleLowerCase('pt-BR');
      const rows = entries.filter(e => !q || [e.actor, e.summary, AUDIT_ACTIONS[e.action], details(e)].join(' ').toLocaleLowerCase('pt-BR').includes(q));
      $('#auditCard').innerHTML = rows.length ? `<div class="table-scroll"><table class="data-table"><thead><tr><th>QUANDO</th><th>QUEM</th><th>AÇÃO</th><th>DETALHES</th></tr></thead><tbody>${rows.map(e => `<tr>
        <td>${esc(dateTime(e.occurredAt))}</td><td>${esc(e.actor)}</td><td>${esc(AUDIT_ACTIONS[e.action] || e.action)}</td>
        <td>${esc(e.summary)}${details(e) ? `<br><small>${esc(details(e))}</small>` : ''}</td></tr>`).join('')}</tbody></table></div>`
        : `<div class="empty-state">${entries.length ? 'Nenhum registro corresponde à busca.' : 'Nenhum registro ainda.'}</div>`;
    };
    $('#auditSearch').addEventListener('input', draw);
    draw();
  } catch (error) {
    $('#auditCard').innerHTML = `<div class="empty-state">${esc(error.message)}</div>`;
  }
}

/* ---------- Minha conta (todos) ---------- */

function accountPage() {
  const envAccount = !currentUser.id;
  $('#app').innerHTML = heading('ACESSO', 'Minha conta', 'Seus dados de acesso.') +
    `<div class="settings-grid"><section class="card settings-card"><h2>${esc(currentUser.displayName)}</h2>
      <p>Usuário <strong>${esc(currentUser.username)}</strong> · ${badge(currentUser.role, 'green')}</p><p class="helper">${esc(ROLE_LABELS[currentUser.role] || '')}</p></section>
    <section class="card settings-card account-form"><h2>Trocar senha</h2>${envAccount
      ? '<p class="helper">Esta conta é definida no servidor. Troque a senha gerando um novo PILOT_ADMIN_PASSWORD_HASH.</p>'
      : `<form id="passwordForm"><label class="field">Senha atual<input name="currentPassword" type="password" required autocomplete="current-password"></label>
      <label class="field">Nova senha<input name="newPassword" type="password" required minlength="10" autocomplete="new-password"></label>
      <label class="field">Repita a nova senha<input name="confirm" type="password" required minlength="10" autocomplete="new-password"></label>
      <p class="helper">Ao trocar a senha, as sessões abertas em outros dispositivos são encerradas.</p>
      <button class="button primary" type="submit">Trocar senha</button></form>`}</section></div>`;
  $('#passwordForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.currentTarget, data = Object.fromEntries(new FormData(form));
    if (data.newPassword !== data.confirm) { notify('A confirmação não confere com a nova senha.'); return; }
    try {
      await api('/api/auth.js', { method: 'PUT', body: { currentPassword: data.currentPassword, newPassword: data.newPassword } });
      form.reset();
      notify('Senha alterada.');
    } catch (error) { notify(error.message); }
  });
}
