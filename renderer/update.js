// Updates: the version at the foot of the sidebar, the Update button in the top bar, and their dialog.
// Main does the work (updater.js); the page asks, and shows the state main answers with.

import { $, el, errText } from './ui.js';

const AUTO = 'bp-update-auto'; // '0' when you do not want banana-phone to look by itself
const DAY = 24 * 60 * 60 * 1000;
const auto = () => { try { return localStorage.getItem(AUTO) !== '0'; } catch { return true; } };

export function updates({ openSessions }) {
  const bp = window.bp;
  let state = null; // main's updateView
  let checking = false;
  let error = '';
  let again = null; // what failed with it, for Try again

  // What the dialog says and what its main button does, for the state things are in.
  function now() {
    const { current, latest, why, installing, progress, ready } = state;
    if (ready) {
      const n = openSessions();
      return { title: `banana-phone ${ready} is installed`, go: 'Restart now', run: restart, bad: !!error,
        text: error || `It starts the next time you open banana-phone, or now if you restart.${n ? `\nRestarting closes your ${n === 1 ? 'open session' : `${n} open sessions`}.` : ''}` };
    }
    if (installing) return { title: `Downloading banana-phone ${latest?.version || ''}`, bar: progress, text: `${Math.floor(progress * 100)}%. You can close this and keep working.` };
    if (checking) return { title: 'Updates', text: 'Looking for updates…' };
    if (error) return { title: 'Updates', text: error, bad: true, go: 'Try again', run: again };
    if (!latest) return { title: 'Updates', text: `banana-phone ${current} is the newest version.` };
    const title = `banana-phone ${latest.version} is out`, mine = `You have ${current}.`;
    if (why) return { title, text: `${mine} ${why}`, changes: latest.changes };
    return { title, changes: latest.changes, go: 'Update', run: install,
      text: `${mine} Update downloads the new one (${Math.round(latest.size / 1e6)} MB) and puts it in place of this one. Your sessions stay open until you restart.` };
  }

  function draw() {
    const { latest, installing, progress, ready, current } = state;
    $('#version').textContent = `Version ${current} · Check for updates`;
    $('#update').hidden = !latest && !ready;
    $('#update').textContent = ready ? 'Restart to update' : installing ? `Updating ${Math.floor(progress * 100)}%` : `Update to ${latest?.version}`;
    const s = now();
    $('#update-title').textContent = s.title;
    $('#update-text').textContent = s.text;
    $('#update-text').classList.toggle('error', !!s.bad);
    $('#update-changes').replaceChildren(...(s.changes || []).map((c) => el('li', { textContent: c })));
    $('#update-bar').hidden = s.bar === undefined;
    $('#update-bar').value = s.bar ?? 0;
    $('#update-go').hidden = !s.go;
    $('#update-go').textContent = s.go || '';
    $('#update-go').onclick = s.run || null;
  }

  // Asks main for something and shows what came of it, an error included.
  async function step(ask, self) {
    error = '';
    again = self;
    draw();
    try { state = (await ask()) || state; }
    catch (e) { error = errText(e); state = await bp.updateState(); }
    checking = false;
    draw();
  }
  function check() { checking = true; return step(bp.updateCheck, check); }
  function install() { Object.assign(state, { installing: true, progress: 0 }); return step(bp.updateInstall, install); }
  function restart() { return step(bp.updateRestart, restart); }

  function open() {
    $('#update-auto').checked = auto();
    draw(); // the number of open sessions may have changed
    $('#update-dlg').showModal();
    if (!$('#update-go').hidden) $('#update-go').focus();
  }
  $('#update').onclick = open;
  $('#version').onclick = () => { if (!state) return; open(); if (!state.installing && !state.ready && !checking) check(); };
  $('#update-page').onclick = () => bp.updatePage();
  $('#update-auto').onchange = (e) => { try { localStorage.setItem(AUTO, e.target.checked ? '1' : '0'); } catch {} };
  // Only while a download is under way: the last of these can arrive after main has answered that it ended.
  bp.onUpdateProgress((p) => { if (state?.installing) { state.progress = p; draw(); } });

  // By itself: at start and once a day after that, and only the button in the top bar shows what it found.
  // Offline or not, a failed look is not worth a message nobody asked for.
  async function quietly() {
    if (!auto() || checking || state.installing || state.ready) return;
    checking = true; // a dialog opened meanwhile says so
    try { state = await bp.updateCheck(); error = ''; }
    catch (e) { if (!state.latest) { error = errText(e); again = check; } } // shown only if that dialog is open: the next click on the version looks again
    checking = false;
    draw();
  }
  bp.updateState().then((s) => {
    state = s;
    draw();
    if (s.installing) install(); // the page was reloaded during a download: wait for the same one
    if (s.packaged) { quietly(); setInterval(quietly, DAY); }
  });
}
