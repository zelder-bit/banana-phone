# What banana-phone tests, and what it does not

This page lists every automated test and check in the repository, in plain words, so you can see the gaps.
Counts are from `npm test` on 2026-12-28 (80 passed) and from `scripts/ui.e2e.js`.

| Suite | File | Tests |
|---|---|---|
| Store | `store.test.js` | 29 |
| Shared folders: the rules | `share.test.js` | 10 |
| Certificates | `certificate.test.js` | 6 |
| Known servers | `knownhosts.test.js` | 4 |
| Remote desktop | `guacd.test.js` | 17 |
| Split tree | `layout.test.js` | 6 |
| Updates | `updater.test.js` | 8 |
| UI end-to-end | `scripts/ui.e2e.js` | 6, the first with 24 steps |

## How to run

| Command | What it runs | Needs | Run by CI? |
|---|---|---|---|
| `npm test` | `node --test`: every `*.test.js` file (80 tests). It does not pick up `scripts/ui.e2e.js`. | Node only, plus `openssl` on the PATH (the fake RDP server makes a certificate with it). No display, no Electron, no Docker. | Yes: CI `test` job, and the Release `build` job before the AppImage is built. |
| `npm run test:electron` | `certificate.test.js` and `guacd.test.js` again, inside Electron's own Node (`ELECTRON_RUN_AS_NODE=1`). This matters because Electron's TLS library is stricter than Node's. | The Electron binary, and `openssl`. No display. | Yes: CI `ui` job. |
| `npm run test:ui` | `scripts/ui.e2e.js`: starts the real app with a throwaway profile and drives it. | Electron, node-pty built for Electron (`npm ci` without `--ignore-scripts`), and a display (CI uses `xvfb-run -a`). No Docker. | Yes: CI `ui` job, with a 10 minute limit. Not run by the Release job. |
| `npm run check:walkthrough` (or `node scripts/check-walkthrough.js`) | Checks that `WALKTHROUGH.md` still matches the code. | Node only. | Yes: CI `test` job and Release `build` job. |
| Secret scan (gitleaks) | Scans the whole git history with `.gitleaks.toml`. | Docker (or a local `gitleaks`). | Yes: `scan.yml`, on every push to any branch and every pull request. Also the optional pre-push hook. |

CI (`ci.yml`) runs on pushes to `main` and on pull requests. The Release workflow (`release.yml`) runs on `v*` tags and also checks that the tag matches the version in `package.json`.

## Store suite (`store.test.js`, 29 tests)

These test `store.js` directly on plain data and temporary files. No Electron, no keyring: passwords here are stand-in strings such as `'ENC'`.

| Test | What it proves |
|---|---|
| search matches every word across fields | Quick search finds a connection only when every word you type appears somewhere in it (name, host, user, folder and so on), and an empty search shows everything. |
| an empty password removes the saved one, undefined keeps it | Saving a connection without touching the password keeps the saved one; clearing it really removes it, for one connection and in a bulk edit. |
| copyPasswordFrom copies the encrypted password unless a new one is given | Duplicate carries the saved password over to the copy, unless you type a new one or clear it, and never changes an existing connection. |
| a saved password stays with its server and account: not copied to another, dropped when re-pointed | A saved password is not copied to a duplicate that names another host, port, type or username, and is removed when a connection is saved with any of those changed and no new password. Renaming, moving or changing the domain keeps it, and changing the host back does not bring it back. |
| bulk update by username changes only that username | Bulk edit by username changes exactly the connections with that username and no others. |
| bulk update by folder includes subfolders but not lookalike names | Bulk edit of folder "Prod" also changes "Prod/Windows" but not a different folder called "Production". |
| bulk update respects ticked ids | Bulk edit changes only the rows you left ticked in the preview. |
| save writes a backup and load round-trips | Saving and loading gives back the same data, a save with backup keeps the old file as `.bak`, and a missing file loads as an empty store. |
| folder icons: unknown name rejected, follow a folder move, removed with the folder | Only real fruit names and the default crate are accepted as folder icons (no file paths), icons follow a moved folder, and deleting a folder deletes its icons. |
| setFolderIcon refuses a folder that does not exist | You cannot set an icon on a folder that is not there. |
| removeFolder refuses a folder with connections in it or below, then removes its subfolders | A folder with connections in it, or in a subfolder, cannot be deleted; an empty one is deleted with its subfolders, and a lookalike name stays. |
| addFolder and upsert list every parent folder | Making "a/b/c", or saving a connection into "x/y", makes every parent folder appear in the sidebar too. |
| a brand-new store keeps insertion order across save and load | In a new store, folders and connections stay in the order you made them after a restart. |
| a file saved before folder icons existed still loads | An older connections file without folder icons still opens. |
| moveConn reorders within and across folders | Moving a connection puts it in the chosen folder in front of the chosen row, or last at the top level. |
| moveFolder takes children along, reorders and un-nests | Moving a folder takes its subfolders and connections with it, a lookalike folder stays put, and a folder can go back to the top level in a chosen place. |
| moveFolder refuses itself, its children and duplicate paths | A folder cannot be moved into itself or its own subfolder, or onto a name that already exists, and a refused move changes nothing. |
| an old file loads alphabetical and keeps a saved order afterwards | A file from before drag-to-reorder opens in the old alphabetical order, and after one move the order you chose is kept. |
| a folder moved by drag keeps its icon, and so do its subfolders | Moving a folder keeps the icons of the folder and its subfolders. |
| upsert keeps only well-formed saved commands | Saved commands from the page are cleaned up: entries without a name and a command are dropped, "Run on start" is only on when it is really `true`, a value that is not a list becomes no commands, and leaving the field out keeps the saved ones. |

## Known servers suite (`knownhosts.test.js`, 4 tests)

These test `knownhosts.js` on temporary files.

| Test | What it proves |
|---|---|
| a server is saved the first time, and a changed fingerprint is reported, not saved | A new server is remembered; one that shows something else later is noticed every time, until you agree to the change. The file is readable by you alone. |
| forgetting a server leaves the others, and says whether there was one | **Forget saved key** removes that server only. |
| an unreadable file is an error, never "no servers known", and is left as it is | A damaged file stops the connection instead of trusting every server anew, and is not overwritten. |
| SSH, RDP and a gateway in front of RDP are kept under names of their own | One machine's SSH key and RDP certificate do not mix, and servers behind one gateway share the gateway's. |

## Certificate suite (`certificate.test.js`, 6 tests)

These test `certificate.js` with a small fake RDP server and a fake gateway on localhost, each with a throwaway certificate made by `openssl`.

| Test | What it proves |
|---|---|
| rdpFingerprint returns the certificate fingerprint after the RDP-to-TLS switch | The app reads an RDP server's certificate fingerprint correctly and notices that the server chose NLA. |
| rdpFingerprint reads a Windows-style certificate (key encipherment only) | The fingerprint can be read from the kind of self-signed certificate Windows uses (this is why the file also runs inside Electron). |
| rdpFingerprint fails fast when the server hangs up or is not RDP | Pointing an RDP connection at a server that hangs up, or at an SSH port, gives a clear error instead of hanging. |
| rdpFingerprint refuses servers that only offer legacy RDP security | A server that offers only old RDP security (no certificate to check) is refused with a clear message. |
| tlsFingerprint reads a gateway's certificate, and fails fast on what is not TLS | The app reads the certificate of a Remote Desktop Gateway, by name or by address, and gives a clear error for something that is not one. |
| resolveHost looks names up with the system resolver (including /etc/hosts) | Host names are looked up the way the rest of the system does (so `/etc/hosts` entries work for RDP and VNC), and an unknown name gives a clear error. |

## Remote desktop suite (`guacd.test.js`, 17 tests)

These test the pieces of `guacd.js` and `sharebox.js` that do not need Docker, and those that do with a stand-in `docker` program. No real RDP or VNC server, and no guacd, is involved.

| Test | What it proves |
|---|---|
| token survives guacamole-lite decryption, non-ASCII password included | The connection details handed to the remote-desktop bridge can be read back intact, including a password with characters like "ä" or "€". |
| RDP settings: pinned certificate, and the admin (console) session only when asked | guacd is told to accept only the pinned certificate and the security the server chose, uses port 3389 by default, and joins the admin (console) session only when you ticked it, never for VNC. |
| the bridge drops the page's requests for files, however they are cut up, and passes the rest | The page cannot ask guacd for the files in a shared folder or their names: those requests are removed between the page and guacd, also when split across messages, while keys, mouse and clipboard pass unchanged. Checked through the real bridge with a stand-in guacd. |
| a character whose bytes guacd sends in two pieces reaches the page whole | Text from the remote desktop (clipboard, file names) with characters like "é" or "€" arrives intact even when guacd's bytes for one character are split across two network reads. Checked with a stand-in guacd that sends the halves 50 ms apart. |

## Updates suite (`updater.test.js`, 8 tests)

These test `updater.js` with a stand-in for GitHub and temporary files. Nothing is downloaded.

| Test | What it proves |
|---|---|
| newer compares versions number by number, and only x.y.z counts | 0.10.0 is newer than 0.9.3, the same or an older version is not an update, and neither is a version written any other way. |
| changes keeps the pull request titles of GitHub's notes | The dialog's list of changes has the titles only, without authors, links and release commits. |
| latest reads the release, builds the address itself, and offers no file it could not check | The download address never comes from the answer, and a release without the AppImage or its digest has nothing to install. |
| latest says in words why it failed | Being offline, asking GitHub too often and a GitHub error each give a clear message. |
| running: only an AppImage this very program was started from may be replaced | Another program's AppImage is never touched, a link to the AppImage is followed, and a deleted one is noticed. |
| install replaces the file under its old name, runnable, and reports progress | The new file has the old name and permissions, and nothing is left beside it: what a killed launch left is removed, another running copy's download is not. |
| install changes nothing when the download is wrong, cut short, too long, refused or stalls | In all five cases the old file is untouched and the half-finished one is removed. |
| relaunch waits for the old process to end, then starts the file with its arguments as they are | The new version starts only after the old one has ended, and odd characters in names and options are safe. |

## UI end-to-end suite (`scripts/ui.e2e.js`, 6 tests, the first with 24 steps)

Starting the app, clicking and typing are in `scripts/ui-driver.js`; the tests are in `ui.e2e.js`.

One test, "tabs, splits, gutter and dialogs", starts the real app with an empty throwaway profile and drives it through the Chrome DevTools Protocol with mouse and keyboard events. The 24 steps run in order and share one app, so a failing step can make later ones fail too.

All 24 steps use local terminals only. No SSH, RDP or VNC session is opened. The SSH connections that test saves are never connected to; the saved-commands and tab steps use saved *local terminal* connections.

| Step | What it proves |
|---|---|
| terminal opens in its own tab | Clicking Terminal opens one tab with a terminal in it. |
| Shift+Terminal splits, the third pane switches to a 2x2 grid | Shift+clicking Terminal adds sessions to the same tab, and with four sessions the tab switches to a 2x2 grid. |
| a tab holds eight sessions in a 3+3+2 grid, a ninth gets a new tab | A tab holds at most eight sessions, laid out as rows of 3, 3 and 2: a ninth opens a new tab, and the tab's close button closes that tab. Closing four panes with their Close buttons leaves the other four running. |
| side-by-side gutter drag widens the first pane | In side-by-side layout, dragging the divider with the mouse widens the first pane by about the distance dragged. |
| stacked gutter drag makes the first pane taller | In stacked layout, dragging the divider makes the first pane taller by about the distance dragged, and it stays taller when another session is added to the tab. |
| nested splits: split a pane down, then right; inner gutter drag; Shift+open; Duplicate; closing collapses | From a 2x2 grid, a pane header's "Split down" puts a new session under that pane only, in half its space, and no other pane moves; the gutter inside that nested split resizes just those two; "Split right" on the new pane nests one level deeper and the dragged size is kept; Shift+Terminal then splits the active pane; Duplicate gives a tab with the same arrangement and sizes; closing the extra panes brings back the 2x2. |
| Tab all, then Split all | "Tab all" gives each session its own tab, and "Split all" gathers them back into one tab. |
| Full screen current fills the window, Back to tab restores the split | The Full screen button pins the selected pane over the whole window and shows the banana; hovering the banana and clicking "Back to tab" puts the four-pane split back with all terminals still there. |
| full screen repeats the header's shared-folder label under the banana | A pane whose header carries the "shared folder" label shows the same words and tooltip next to the buttons under the banana in full screen, and a pane without the label shows none. The label is placed on a terminal's header by the test, since no RDP server is available. |
| the pane button pops a session into its own tab | The "Own tab" button on a pane header moves that session into a new tab. |
| edit dialog: Esc cancels, Enter saves, Esc after a save still cancels | In the New connection dialog, Esc saves nothing, Enter saves, a quick save then reopen neither loses nor repeats the save, and Esc after that still saves nothing. |
| folder prompt: Esc cancels, Enter creates the folder | In the New folder prompt, Esc creates nothing, and Enter creates the folder and shows it in the sidebar. |
| dragging a connection onto a folder moves it and the order is saved | Dropping a connection on a folder moves it there and the move is saved. |
| folders: set an icon, drag a folder into another with its contents, only empty folders delete | "Change icon…" in a folder's right-click menu sets its fruit; dropping a folder on another moves it there with its connection and its icon; deleting a folder that still holds a connection is refused with a message. The crate tile is shown as the current icon of a folder that has none. |
| tabs are grouped by folder with a chip; mixing folders in one tab makes it Mixed | A local-terminal connection saved in a folder opens as the first tab with that folder's chip; plain terminals get a "No folder" chip; splitting a terminal into the folder's tab moves it to the "Mixed" group at the end. |
| tab groups follow the sidebar order, even for a subfolder made later | A subfolder created after another top-level folder still has its tabs placed where the sidebar draws it (inside its parent), not at the end. |
| tab right-click: rename, duplicate, reconnect, close others | From a tab's right-click menu: Rename changes its title, Duplicate opens the same two sessions with the same name, Close other tabs leaves only it, Reconnect gives fresh terminals under the same name, and after one session's saved connection is deleted, Reconnect keeps that session running and says so. |
| saved commands: edited in the dialog, run on start, run again from the pane menu | The Saved commands box is shown for a local terminal and hidden for RDP; a command typed in it is saved; marked "Run on start" it runs when the connection opens (the terminal shows its output); the pane header's "Run:" runs it again; and the sidebar's "Run:" with no session open opens one and runs it there. |
| saved password: kept on an edit, asked for again when the server changes, copied by Duplicate only to the same server | The password box says "(copied)" or "(unchanged)" until the host is changed, then asks for the password again; a duplicate saved for another host has no password, an edit that changes nothing keeps it, and an edit that changes the host removes it. |
| the sidebar grip widens the list, collapse still hides it, and the width survives a reload | Dragging the sidebar's edge widens it by the distance dragged, Ctrl+B-style collapse still slides it fully out at the new width, and after a reload the width is the same. This step reloads the window, so it must stay last. |

A separate test, **Save and connect: a new connection, an edited one, and a refused save**, makes a local terminal connection with that button (saved once, opened in a tab), edits it the same way (still one connection, and a second tab under the new name), checks that Enter only saves, and checks that a save the app refuses opens no tab.

A separate test, **typing exit closes the session's pane, and the tab with its last one**, opens two local terminals in one tab and types `exit` into each. The first `exit` closes only that pane; the second closes the tab too. That is the "you ended it, so it closes" path; the "ended in error, so the message stays" path is in the SSH test below, and RDP sign-out needs a real Windows server and is checked by hand.

Another, **SSH: signs in, runs on start, types, follows the size, and asks when the host key changes**, connects to a small SSH server the test starts on this computer. It checks that the saved password signs in, that a new host key is announced and saved, that a "Run on start" command and what you type arrive, that the server hears of a new size, that `exit` closes the pane, and that a refused sign-in stays on screen. Then the server comes back with another key: Cancel refuses it before the password is sent, Trust connects, and the next time it is not asked about. The keyring and the dialog are stand-ins.

**SSH: a size changed while connecting reaches the server, and split characters arrive whole** uses the same server, but holds it back. The pane is made narrower while the sign-in waits, and again while the shell is being opened: the shell must be asked for at the first new size, and the server must then hear of the second. The server also sends its text one byte at a time, as normal and as error output, and the characters must come out whole.

The last, **update: found, refused when damaged, installed, and started after a restart**, goes the whole way to a new version with a stand-in for GitHub and a small script as the new AppImage.

The two drag steps do not use a real mouse drag. Real mouse drags sent through DevTools do not start HTML drag-and-drop, so the test fires synthetic `dragstart`, `dragover` and `drop` events on the row and the folder. It proves the drop handling works, not that a real mouse drag starts one. (The two gutter steps do use real mouse events.)

The full screen step checks that the pane covers the page. It does not check that the real window went full screen at the window-manager level.

## Checks that are not tests

### Walkthrough check (`scripts/check-walkthrough.js`)

Fails when `WALKTHROUGH.md` has drifted from the code. Its three rules:

1. Every source file (`.js`, `.mjs`, `.html`, `.css` and `package.json`, outside `node_modules`, `dist`, `.git`, `.claude`, `fonts` and `svg`) must be named in `WALKTHROUGH.md`.
2. Every IPC channel used in `preload.js` must be named in `WALKTHROUGH.md`.
3. Every line of every `js`, `css`, `html` or `json` code block in `WALKTHROUGH.md` must still exist somewhere in the source. A block marked with an extra word (for example `js example`) is skipped, and lines with an elision ("…" or "...") are skipped.

It says nothing about whether the code works.

### Secret scan (gitleaks)

- CI (`scan.yml`): on every push to any branch and every pull request, gitleaks v8.28.0 in Docker scans the whole history with `.gitleaks.toml` and fails if it finds secrets or personal data.
- Pre-push hook (`.githooks/pre-push`): the same scan before each push. It is off until you run `git config core.hooksPath .githooks` once per clone. It uses a local `gitleaks` or Docker; if it finds neither it prints a warning and lets the push through. `git push --no-verify` skips it.

## Not tested

"Logic tested, UI not" means a unit test covers the underlying store or helper code, but nothing checks the screen or the wiring to it. "Not tested at all" means no automated test touches it.

### SSH

Password login, trust on first use and a changed host key are tested against a stand-in server (the SSH test above). Not tested:

- The words and the default button of the "host key changed" dialog: the test replaces the dialog.
- Key file login, including `~` in the path, the passphrase, and the error for an unreadable key: not tested at all.
- SSH agent login: not tested at all.
- Keyboard-interactive login, and that a key passphrase is never sent to the server as an answer: not tested at all.
- An unreadable `known_hosts.json` refusing to connect instead of trusting everything anew: logic tested (`knownhosts.test.js`), connection not.
- "Forget saved key" in the connection menu, for SSH and RDP: logic tested (`knownhosts.test.js`), menu not.
- Saved commands on SSH: a command picked from the sidebar with no session open, and that keys typed before the shell is ready are dropped: not tested ("Run on start" is).

### RDP and VNC

- The RDP certificate trust on first use and the "certificate changed" dialog: logic tested, UI not (the fingerprint probe, the pinned settings and the trust store are tested; the dialog is not).
- Any real RDP or VNC session through guacd and Docker: not tested at all.
- Starting guacd, reusing a running container of the right image, replacing one of the wrong image, restarting after the container dies, and stopping it on quit only if this launch started it: not tested at all.
- The "Docker is not installed" message: tested together with the installed guacd (`guacd.test.js`, "without Docker…"), with a stand-in `guacd` program.
- A real guacd installed on the computer (version 1.6.0 or newer) carrying a session: not tested at all; only the stand-in has been run.
- The remote screen scaling to the pane and asking the server for the pane size: not tested at all.
- A remote session ending: "Disconnected", an error, or a normal sign-out closing the pane: not tested at all.
- Keyboard input reaching only the focused remote pane: not tested at all.
- The fallback to RSA key exchange for a Windows certificate that Electron rejects at first: logic tested only as far as the "Windows-style certificate" test reaches; the retry and its error message are not tested on their own.

### Clipboard

- Text clipboard sharing with remote desktops, both directions, and that it is not echoed back: not tested against a real remote desktop.
- The per-connection clipboard choice: tested as settings (`guacd.test.js`: `disable-copy` and `disable-paste` for each word), as saved data (`store.test.js`: an unknown word is saved as `off`) and in the page (a `scripts/ui.e2e.js` step, with a stand-in for the Guacamole client). That guacd itself drops the clipboard in a closed direction is not tested: it needs a real RDP or VNC server.
- Paste sanitising (`clean` in `renderer/clipboard.js`, which strips control characters from pasted text): not tested at all, not even as a unit test.
- Ctrl+Shift+C and Ctrl+Shift+V in a terminal: not tested at all.

### Passwords and the keyring

- Encrypting passwords with the system keyring when saving, and decrypting them when connecting: not tested at all (the store tests use stand-in strings).
- The "system keyring is locked or unavailable" error: not tested at all.
- The renderer never receiving passwords, only whether one is stored: not tested at all.
- The edit dialog's "clear password" box: logic tested, UI not. The "(unchanged)" / "(copied)" / "Enter it again" hints: tested in the UI for a changed host.

### Connections and folders in the sidebar

- Bulk edit dialog: preview, unticking rows, applying, and the timestamped backup it writes: logic tested, UI not.
- Quick search dialog (Ctrl+K), arrow keys, Enter to connect, Shift+Enter to split: logic tested, UI not (only the matching rule is tested).
- Folder icon picker ("Change icon…"): tested in the UI for one folder and one fruit. Keyboard use of the picker: not tested at all.
- Move up / Move down menu items for connections and folders: logic tested, UI not.
- Reordering by drag (drop on the top edge of a folder or on a row), and dropping on the empty part of the list to go back to the top level, in the real app: logic tested, UI not. "Connection onto a folder" and "folder into a folder" are tested in the UI, with synthetic events.
- Open or closed folder state following a moved folder, and being remembered across restarts: not tested at all.
- Delete connection (with its confirm box and the `.bak` it writes): logic tested, UI not.
- Delete folder: the refusal and its message for a non-empty folder are tested in the UI. Deleting an empty folder: logic tested, UI not.
- Duplicate: logic tested; in the UI only what happens to the saved password.
- New subfolder, New connection here, Open all in split (and the "first 8 of N" toast): not tested at all.
- Editing an existing connection, switching protocol (port placeholder, RDP-only fields), tags, and the admin session box: not tested at all.
- Connecting by double-click, Enter on a row, or "Connect in new tab" / "Connect in split" from the menu: not tested at all.
- A corrupt `connections.json` showing an error and refusing to start instead of starting empty: not tested at all (only a missing file is tested).

### Tabs, panes and terminals

- That a local terminal actually runs a shell: tested only through saved commands (their output appears). Typing into it by keyboard: not tested at all.
- A session ending ("session ended — press any key to close") and the pane closing on a key: not tested at all.
- Dragging a pane header onto a tab, or onto the empty tab bar: not tested at all.
- Switching tabs by clicking, Ctrl+Tab and Ctrl+Shift+Tab, and middle-click to close a tab: not tested at all.
- The tab menu's layout rows, "Split all into this tab", "Give each session its own tab" and "Close tabs to the right": not tested at all (the toolbar buttons that do the same are).
- Ctrl+Shift+T for a new terminal and Ctrl+Alt+Arrow to move between panes: not tested at all.
- Closing a pane while it is still connecting: not tested at all.
- The shell environment cleanup when running from the AppImage (AppImage variables and paths removed): not tested at all.
- Reloading the window ending its shells: not tested at all.

### Full screen

- The Ctrl+Alt+F shortcut, both to enter and to leave: not tested at all.
- The Minimize button on the banana: not tested at all.
- Leaving full screen when the session ends or the pane closes: not tested at all.
- Leaving full screen when the window manager takes the window out of full screen: not tested at all.
- Leaving full screen when you switch to another tab: not tested at all.
- A remote-desktop pane in full screen: not tested at all. This includes its Ctrl+Alt+Del button; the test only checks that a terminal does not get one. The shared-folder label under the banana is tested only with a label the test puts on a terminal's header, not with a real shared session, and not for a pane that goes full screen while still connecting.
- Send Ctrl+Alt+Del and Type clipboard in a remote desktop's pane, tab and sidebar menus, the keys they send, and what Windows does with them: not tested at all (the saved-commands step only checks that a terminal's pane, tab and sidebar menus do not offer them). The character-to-keysym rule behind Type clipboard, `keysymsOf`, has a unit test in `store.test.js`.
- That the real window goes full screen (not just the pane covering the page): not tested at all.

### Look and window

- Theme toggle, and that it is remembered: not tested at all.
- Sidebar collapse by the button is tested together with resizing; Ctrl+B, and that collapse is remembered: not tested at all.
- Sidebar resize by keyboard (← →), double-click to reset, and narrowing when the window gets smaller: not tested at all.
- Error toasts for failed calls to the main process: one is tested in the UI (deleting a non-empty folder). The others: not tested at all.

### App and packaging

- Updating a real AppImage from the real GitHub: done by hand once (a 0.5.3 build that updated itself to the published 0.5.4 and restarted, with FUSE), not by any automatic test.
- The daily look for updates, and that unticking the box stops it: not tested at all.
- Single-instance lock: a second launch focusing the first window instead of opening another: not tested at all.
- Quitting on SIGTERM or SIGINT and closing sessions on quit: not tested at all.
- The packaged AppImage: it is built by the Release job but never started or tested. In particular, nothing checks that `store.js` loading `renderer/shared.mjs` (an ES module, through `require`) works from inside the package.
- That native `node-pty` loads on the oldest Linux the AppImage targets: not tested at all.
