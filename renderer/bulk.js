// The bulk edit dialog: change the account of every connection with one username, or in one folder.
import { $, el, toast } from './ui.js';

const bform = $('#bulk-form');

// What this needs from the page: refresh, and view(), the list as it is now.
export function bulkDialog({ refresh, view }) {
  let bulkFilter = null;

  function openBulk(by = 'username', value = '') {
    bform.reset();
    bform.elements.by.value = by;
    bform.elements.value.value = value;
    $('#bulk-err').hidden = true;
    bulkOptions();
    bulkPreview();
    $('#bulk-dlg').showModal();
  }

  function bulkOptions() {
    const vals = bform.elements.by.value === 'folder' ? view().folders : [...new Set(view().connections.map((c) => c.username).filter(Boolean))].sort();
    $('#bulk-values').replaceChildren(...vals.map((v) => el('option', { value: v })));
  }
  bform.elements.by.onchange = () => { bform.elements.value.value = ''; bulkOptions(); bulkPreview(); };
  bform.elements.value.oninput = () => bulkPreview();

  async function bulkPreview() {
    const by = bform.elements.by.value;
    const value = bform.elements.value.value.trim();
    bulkFilter = value || by === 'username' ? { [by]: value } : null; // empty folder would mean "everything"
    const rows = bulkFilter ? await window.bp.bulkPreview(bulkFilter) : [];
    $('#bulk-matches').replaceChildren(...rows.map((r) => el('label', {},
      el('input', { type: 'checkbox', checked: true, value: r.id }),
      el('span', { textContent: r.name }), el('span', { className: 'meta', textContent: `${r.username || '—'} · ${r.folder || 'no folder'}` }))));
  }

  $('#bulk-apply').onclick = async (e) => {
    e.preventDefault();
    const f = bform.elements;
    const err = (m) => { $('#bulk-err').textContent = m; $('#bulk-err').hidden = false; };
    const ids = [...document.querySelectorAll('#bulk-matches input:checked')].map((i) => i.value);
    if (!bulkFilter || !ids.length) return err('Nothing selected.');
    if (f.clearPassword.checked && (f.password.value || f.password2.value)) return err('Either set a new password or remove it, not both.');
    if (f.password.value !== f.password2.value) return err('Passwords do not match.');
    const patch = { username: f.username.value.trim() || undefined, password: f.password.value || undefined, domain: f.domain.value.trim() || undefined, clearPassword: f.clearPassword.checked };
    if (!patch.username && !patch.password && !patch.clearPassword && patch.domain === undefined) return err('Fill in at least one new value.');
    const what = patch.clearPassword ? 'Remove the saved password of' : 'Update';
    if (!confirm(`${what} ${ids.length} connection${ids.length > 1 ? 's' : ''}? A backup of the old file is kept.`)) return;
    const res = await window.bp.bulkApply({ ...bulkFilter, ids }, patch);
    $('#bulk-dlg').close();
    refresh(res);
    toast(`Updated ${res.result} connection${res.result === 1 ? '' : 's'} 🍌`);
  };

  return { openBulk };
}
