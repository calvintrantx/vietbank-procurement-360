// Tiện ích E2E: phát hành bộ Custom Field cho một đối tượng qua Maker (admin) › Checker (manager) › Approver (director).
// Mỗi đối tượng chỉ có một bộ trường: nếu đã có thì tạo phiên bản mới = bộ đang hiệu lực + trường / nhóm mới (giữ trường cũ
// để không vướng đánh giá ảnh hưởng với dữ liệu đã nhập). Phiên bản đang mở dở (nếu có) được rút lại trước.
export async function publishFieldSet({ admin, manager, director }, entity, { fields, groups = [], name, note }) {
  const items = await admin('GET', '/config/items?kind=CUSTOM_FIELD_SET');
  const rows = Array.isArray(items.body) ? items.body : (items.body?.items ?? []);
  const existing = rows.find((i) => i.entity === entity);
  let versionId;
  let created;
  if (!existing) {
    const code = `E2E_${entity.toUpperCase()}_FIELDS_${Date.now().toString().slice(-6)}`;
    created = await admin('POST', '/config/items', { kind: 'CUSTOM_FIELD_SET', code, name, payload: { entity, groups, fields }, change_note: note });
    versionId = created.body?.version?.id;
  } else {
    const item = await admin('GET', `/config/items/${existing.id}`);
    for (const v of item.body.versions.filter((x) => ['DRAFT', 'IN_REVIEW', 'REVIEWED'].includes(x.status))) {
      await admin('POST', `/config/versions/${v.id}/withdraw`);
    }
    const base = item.body.active_version_id ? (await admin('GET', `/config/versions/${item.body.active_version_id}`)).body.payload : { entity, fields: [] };
    const keys = new Set(fields.map((f) => f.key));
    const gkeys = new Set(groups.map((g) => g.key));
    const baseGroups = (base.groups ?? []).filter((g) => !gkeys.has(g.key));
    const payload = {
      ...base,
      fields: [...base.fields.filter((f) => !keys.has(f.key)), ...fields],
      ...(baseGroups.length + groups.length ? { groups: [...baseGroups, ...groups] } : {}),
    };
    created = await admin('POST', `/config/items/${existing.id}/drafts`, { payload, change_note: note });
    versionId = created.body?.id;
  }
  const valid = created.body?.version?.validation?.valid ?? created.body?.validation?.valid;
  const steps = {
    created: created.status === 201 && !!versionId && valid === true,
    createdStatus: created.status,
    submit: (await admin('POST', `/config/versions/${versionId}/submit`)).status === 200,
    review: (await manager('POST', `/config/versions/${versionId}/review`, { decision: 'pass' })).status === 200,
  };
  steps.approve = (await director('POST', `/config/versions/${versionId}/approve`, { decision: 'approve' })).status === 200;
  return { versionId, steps };
}
