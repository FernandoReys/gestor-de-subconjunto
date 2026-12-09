'use strict';
// Registro de auditoria atribuído ao usuário da sessão.

/** Consulta (ainda não executada) que grava um evento; pode entrar numa transação. */
function auditQuery(sql, user, { action, entityType, entityId = '', summary = '', before = null, after = null }) {
  return sql`INSERT INTO audit_logs (id, user_id, actor_name, action, entity_type, entity_id, summary, before_data, after_data)
    VALUES (gen_random_uuid(), ${user?.id || null}::uuid, ${user?.displayName || user?.username || 'sistema'}, ${action}, ${entityType},
      ${String(entityId)}, ${summary}, ${before === null ? null : JSON.stringify(before)}::jsonb, ${after === null ? null : JSON.stringify(after)}::jsonb)`;
}

function byId(list) {
  return new Map((list || []).map(item => [item.id, item]));
}

/** Resume o que mudou entre o estado salvo e o enviado. */
function diffState(before, after) {
  const changes = {};
  const compare = (key, label, beforeList, afterList, fields) => {
    const old = byId(beforeList), next = byId(afterList);
    const added = [...next.values()].filter(x => !old.has(x.id)).map(label);
    const removed = [...old.values()].filter(x => !next.has(x.id)).map(label);
    const changed = [...next.values()]
      .filter(x => old.has(x.id) && fields.some(f => JSON.stringify(old.get(x.id)[f] ?? null) !== JSON.stringify(x[f] ?? null)))
      .map(label);
    if (added.length || removed.length || changed.length) changes[key] = { added, removed, changed };
  };
  compare('employees', x => x.name, before.employees, after.employees, ['name', 'sector', 'role', 'present', 'allowed', 'fixed', 'registration', 'notes']);
  compare('fps', x => x.fp, before.fps, after.fps, ['fp', 'name', 'status', 'revision', 'variation', 'market']);
  compare('schedules', x => `${x.date} ${x.shift || ''} ${x.fp || ''}`.trim(), before.schedules, after.schedules, ['status', 'notes']);
  return changes;
}

function describeChanges(changes) {
  const names = { employees: 'Funcionários', fps: 'FPs', schedules: 'Escalas' };
  const parts = Object.entries(changes).map(([key, c]) => {
    const bits = [];
    if (c.added.length) bits.push(`${c.added.length} incluído(s)`);
    if (c.changed.length) bits.push(`${c.changed.length} alterado(s)`);
    if (c.removed.length) bits.push(`${c.removed.length} removido(s)`);
    return `${names[key]}: ${bits.join(', ')}`;
  });
  return parts.length ? parts.join(' · ') : 'Parâmetros da escala atualizados';
}

module.exports = { auditQuery, diffState, describeChanges };
