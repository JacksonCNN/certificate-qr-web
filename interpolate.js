// interpolate.js — "Worksheet" page (Correction Worksheets). Supports
// any number of independent worksheets ("tabs") open at once in this
// one page load — each tab has its own equipment/table/unit selection
// and its own interpolation table — but every tab reads and writes the
// SAME shared scan history (history.js's storage), which scans.html's
// Scans page also browses.
//
// The QR scanner itself lives once on this page (not duplicated per
// tab — that was tried early on and was awkward, one camera instance is
// enough) — a certificate scanned with it adds to the shared history AND
// selects that equipment into whichever tab is currently active. A
// customer's equipment sticker fills in that tab's UUT info instead
// (ant-item.js), and a lab equipment label is for the Lab Log. Opening a
// past scan from the Scans page and choosing "Use in a worksheet"
// hands off the other way: see history.js's PENDING_WORKSHEET_EQUIP_KEY
// and the boot section at the bottom of this file.
//
// Lab Correction Rdg is linearly interpolated from the selected scope/
// unit table's rows — [labRdg, correction, uncertainty] triples, same
// shape the QR itself encodes (equipment-tracker's exportQrCertificates.js)
// — treating labRdg as the x-axis and correction as the y-axis. A Lab
// Rdg outside the reference table's own min/max range is refused (shown
// as an error in that row) rather than extrapolated or clamped, so the
// tool never silently guesses beyond what was actually measured.

const DEFAULT_ROW_COUNT = 5;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// --- Scan a QR code (shared by every tab — one scanner, not one per
// tab) ---
// Ported from what used to be scans.html/app.js's decode logic. What each
// kind of code does is takeScan, below. A certificate's payload is added to
// the shared history (same as before) and selected into whichever tab is
// currently active — see setActiveTab()/activeTabId below, declared later
// in this file but already in scope by the time any of this actually runs
// (user interaction, not page load).

const scanCanvas = document.getElementById('scan-canvas');
const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
const scanDropzone = document.getElementById('dropzone');
const scanFileInput = document.getElementById('file-input');
const scanStatusEl = document.getElementById('scan-status');
const scanControlsEl = document.getElementById('scan-controls');
const scanConfirmEl = document.getElementById('scan-confirm');
const scanConfirmTextEl = document.getElementById('scan-confirm-text');
const rescanBtn = document.getElementById('rescan-btn');

// Once the active tab already has equipment selected, the full
// scanner (upload/camera picker) collapses to a one-line confirmation
// so it stops taking up space it no longer needs — Rescan brings it
// back. Reset on every tab switch (see setActiveTab below) so a
// Rescan on one tab doesn't leave another tab's scanner stuck open.
let scanForceExpanded = false;

// The scanner opened out by scanFromWorksheet: only until it closes.
let expandedForCamera = false;

const activeTab = () => tabInstances.find((t) => t.id === activeTabId);

function updateScanSectionState() {
  const active = activeTab();
  const state = active ? active.api.getState() : null;
  const collapsed = Boolean(state && state.equipmentId) && !scanForceExpanded;

  scanConfirmEl.classList.toggle('hidden', !collapsed);
  scanControlsEl.classList.toggle('hidden', collapsed);
  if (!collapsed) return;
  // Collapsing hides the viewfinder — e.g. switching to a tab that
  // already has its equipment — so a camera still running under it is
  // stopped rather than left on out of sight.
  qrScanner.stop();

  const entries = loadHistory();
  const entry = entries.find((e) => e.id === state.equipmentId && e.cert === state.equipmentCert);
  scanConfirmTextEl.textContent = '';
  scanConfirmTextEl.appendChild(document.createTextNode('Scanned '));
  const strong = document.createElement('strong');
  strong.textContent = state.equipmentId;
  scanConfirmTextEl.appendChild(strong);
  if (entry && entry.name) scanConfirmTextEl.appendChild(document.createTextNode(` — ${entry.name}`));
}

rescanBtn.addEventListener('click', () => {
  scanForceExpanded = true;
  updateScanSectionState();
});

// Closing the camera takes its step back out of the browser's history
// (scanner.js's setFullPage), and the browser then puts the page back where
// it was scrolled to, which on a slow phone takes a moment. A scroll of our
// own only stays if it comes after that.
function afterCameraCloses(callback, tries = 20) {
  const closing = Boolean(window.history.state && window.history.state.certqrScanner);
  setTimeout(() => {
    if (closing && tries > 0) afterCameraCloses(callback, tries - 1);
    else callback();
  }, 100);
}

// The same camera, opened from a worksheet's UUT info. The scanner may be
// folded to its one line, so it's opened out for it, and folds again when
// the camera closes (onClose below) — unless the camera couldn't be opened:
// the scanner says why, so that's what is brought into view.
async function scanFromWorksheet() {
  expandedForCamera = !scanForceExpanded;
  scanForceExpanded = true;
  updateScanSectionState();
  scanStatusEl.classList.add('hidden');
  await qrScanner.start();
  if (scannerStage.dataset.state === 'error') afterCameraCloses(() => scannerStage.scrollIntoView({ behavior: 'smooth', block: 'center' }));
}

function showScanStatus(message, isError) {
  scanStatusEl.textContent = message;
  scanStatusEl.classList.remove('hidden');
  scanStatusEl.classList.toggle('scan-status-error', Boolean(isError));
  scanStatusEl.classList.toggle('scan-status-ok', !isError);
}

scanDropzone.addEventListener('click', () => scanFileInput.click());
scanDropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  scanDropzone.classList.add('dragover');
});
scanDropzone.addEventListener('dragleave', () => scanDropzone.classList.remove('dragover'));
scanDropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  scanDropzone.classList.remove('dragover');
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) decodeImageFile(file);
});
scanFileInput.addEventListener('change', () => {
  const file = scanFileInput.files && scanFileInput.files[0];
  if (file) decodeImageFile(file);
  scanFileInput.value = '';
});

function decodeImageFile(file) {
  scanStatusEl.classList.add('hidden');
  const img = new Image();
  const objectUrl = URL.createObjectURL(file);
  img.onload = () => {
    scanCanvas.width = img.naturalWidth;
    scanCanvas.height = img.naturalHeight;
    scanCtx.drawImage(img, 0, 0);
    const imageData = scanCtx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
    URL.revokeObjectURL(objectUrl);
    decodeQrImage(imageData, true).then((code) => {
      if (!code) {
        showScanStatus('No QR code found in that image. Try a clearer/closer photo of just the code.', true);
        return;
      }
      handleDecodedQr(code);
    });
  };
  img.onerror = () => {
    URL.revokeObjectURL(objectUrl);
    showScanStatus('Could not read that file as an image.', true);
  };
  img.src = objectUrl;
}

// The camera side — the full-page viewfinder, auto-zoom, torch, success
// feedback — is scanner.js. All it needs from this page is which kind of
// code it was shown (scanner.js's readScannedQr) and what to do with each
// (takeScan, below). A code of no kind this app reads leaves the camera
// running: the scanner shows a short reason over the picture, and the full
// one is left in the status line under it for when the scanner closes.
const scannerStage = document.querySelector('#scanner [data-role="stage"]');
const qrScanner = createQrScanner({
  root: document.getElementById('scanner'),
  validate(code) {
    const scanned = readScannedQr(code);
    if (!scanned.kind) {
      showScanStatus(scanned.error, true);
      return { rejected: scanned.hint };
    }
    if (scanned.kind === 'certificate' && !hasValidCertificate(scanned.payload)) {
      // Not a code to keep scanning past — the camera closes first, so
      // the pop-up isn't sitting on top of a live viewfinder.
      setTimeout(() => {
        qrScanner.stop();
        refuseDueCertificate(scanned.payload);
      }, 0);
      return {};
    }
    return { accepted: scanned };
  },
  onResult: takeScan,
  onClose() {
    if (!expandedForCamera || scannerStage.dataset.state === 'error') return;
    expandedForCamera = false;
    scanForceExpanded = false;
    updateScanSectionState();
  },
});
document.querySelectorAll('#scanner [data-role="start"]').forEach((btn) => {
  btn.addEventListener('click', () => scanStatusEl.classList.add('hidden'));
});

// A label with no certificate still within its due date (history.js's
// hasValidCertificate) is turned away rather than saved: a message
// pops up saying so, and it stays in the status line for after the
// pop-up is dismissed. One with some certificates past their date and
// some not is taken: the ones that are past can't be picked for a
// table, and the status line says how many that is.
function refuseDueCertificate(payload) {
  const message = dueCertificateMessage(payload);
  showScanStatus(message, true);
  window.alert(message);
}

function acceptCertificate(payload) {
  addToHistory(payload);
  const activeTab = tabInstances.find((t) => t.id === activeTabId) || tabInstances[0];
  scanForceExpanded = false; // a fresh scan re-collapses the scanner, even after a manual Rescan
  if (activeTab) activeTab.api.selectEquipment(payload);
  const label = payload.name ? `${payload.id} — ${payload.name}` : payload.id;
  const certificates = scanCertificates(payload);
  const past = certificates.filter((certificate) => isCalibrationDue(certificate.due)).length;
  const pastNote = past > 0 ? ` ${past} of its ${certificates.length} certificates ${past === 1 ? 'is' : 'are'} past the due date and can't be used.` : '';
  showScanStatus(`✓ Scanned ${label} — added to Calibration info below.${pastNote}`, false);
}

// A code read from a photo: the same as one read by the camera.
function handleDecodedQr(code) {
  const scanned = readScannedQr(code);
  if (!scanned.kind) showScanStatus(scanned.error, true);
  else if (scanned.kind === 'certificate' && !hasValidCertificate(scanned.payload)) refuseDueCertificate(scanned.payload);
  else takeScan(scanned);
}

// What each kind of code does on this page.
function takeScan(scanned) {
  if (scanned.kind === 'customer') takeCustomerSticker(scanned.sticker);
  else if (scanned.kind === 'equipment') offerLabLog(scanned.label);
  else acceptCertificate(scanned.payload);
}

// Lab equipment's own label is for logging it out and in, on the Lab Log
// page. A worksheet has no use for it: it holds no correction factors.
async function offerLabLog(label) {
  const message = `${label.id} is lab equipment: that label is for logging it out and in. For its correction factors, scan its certificate QR.`;
  showScanStatus(message, true);
  const answer = await askChoice({
    title: 'That\'s an in / out label',
    note: message,
    choices: [['Log it out / in now', 'log', 'main'], ['Cancel', null, 'quiet']],
  });
  if (answer !== 'log') return;
  setPendingScan('equipment', label);
  window.location.href = 'lablog.html';
}

// A customer's equipment goes into the worksheet that's open (ant-item.js).
// One that is another item's, or is saved as a record already, isn't simply
// taken over: it may be the next job that's being started.
async function takeCustomerSticker(sticker) {
  const { api } = activeTab();
  const current = api.antItem.getUrl();
  const saved = api.getRecordId();
  if (current ? current !== AntItem.urlOf(sticker) : saved) {
    const { uutModel, uutSerial } = api.getState();
    const answer = await askChoice({
      title: `Where should ${sticker.says.id || 'this equipment'} go?`,
      note: `The worksheet that's open is ${current ? `for ${api.antItem.getId() || 'other equipment'}` : `already saved, as “${formatUutLabel(uutModel, uutSerial)}”`}.`,
      choices: [['In a new worksheet', 'new', 'main'], ['In this worksheet', 'this'], ['Cancel', null, 'quiet']],
    });
    if (!answer) return;
    if (answer === 'new') addTab(null);
  }
  activeTab().api.takeSticker(sticker);
  showScanStatus(`✓ Scanned ${sticker.says.id || 'customer equipment'} — see UUT info below.`, false);
}

// --- Customer equipment the website hasn't been asked about yet ---
// Every worksheet waiting for it, whichever tab it's in, is tried when the
// page opens, when the phone is online again, when the app is come back to
// and every half minute.
const ANT_RETRY_MS = 30 * 1000;

function pullWaitingItems() {
  if (document.hidden) return;
  tabInstances.forEach((tab) => { if (tab.api.antItem.isWaiting()) tab.api.antItem.pull(true); });
}
window.addEventListener('online', pullWaitingItems);
window.addEventListener('certqr:server-account', pullWaitingItems);
document.addEventListener('visibilitychange', pullWaitingItems);
setInterval(pullWaitingItems, ANT_RETRY_MS);

// What the website says differently from what was keyed in is asked about
// once it's a good moment: that worksheet is the one that's open, nothing
// else is over the page, and nobody is in the middle of typing.
const TYPING_PAUSE_MS = 3000;
let lastTypedAt = 0;
let askTimer = null;
document.addEventListener('input', () => { lastTypedAt = Date.now(); }, true);

function askWhenItSuits() {
  clearTimeout(askTimer);
  const tab = activeTab();
  if (!tab || !tab.api.antItem.wantsAnswer()) return;
  const busy = document.hidden
    || Date.now() - lastTypedAt < TYPING_PAUSE_MS
    || document.documentElement.classList.contains('scanner-open')
    || document.querySelector('[aria-modal="true"], .photo-viewer');
  if (busy) askTimer = setTimeout(askWhenItSuits, 1000);
  else tab.api.antItem.ask(true);
}

// --- Unit conversion (Pressure, Temperature, Current & Voltage) ---
// calc-core.js, the calculation engine shared with Digital Worksheet
// Designer (copied from it by npm run sync-calc-core), so a certificate is
// read the same way in both apps.
const { normalizeUnit, unitCategory, convertUnit, UNITS_BY_CATEGORY } = CalcCore;

// --- Row math helpers (stateless) ---

function formatNumber(n) {
  if (!Number.isFinite(n)) return '—';
  // Up to 6 decimal places, trimmed of trailing zeros — matches the
  // precision certificate data is typically recorded at without printing
  // long floating-point tails from the interpolation arithmetic.
  return parseFloat(n.toFixed(6)).toString();
}

// Averages every number found in a UUT Rdg cell — accepts more than one
// reading separated by commas, whitespace, or "/" (e.g. "10.1, 10.3 10.2"),
// per the explicit ask that this column feed an AVERAGE UUT reading into
// the Correction Rdg formula. A single number is just an average of one.
function parseUutAverage(text) {
  const nums = (text || '')
    .split(/[,\s/]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (nums.length === 0) return null;
  return nums.reduce((sum, n) => sum + n, 0) / nums.length;
}

// A Scale Resolution as typed — "0.02" — is the UUT's readability: the
// smallest step its display moves in, so every reading it can show is a
// multiple of that. Returns the step and the decimal places it's
// written to ("0.02" → 2, "0.5" → 1, "1" → 0), or null when the field
// is blank, zero, or not a plain number.
function parseResolution(text) {
  const match = (text || '').trim().match(/^\d*\.?(\d*)$/);
  if (!match || !/\d/.test(match[0])) return null;
  const step = Number(match[0]);
  return step > 0 ? { step, decimals: match[1].length } : null;
}

// One reading moved to the nearest multiple of the resolution — 57.03
// at 0.02 is 57.04 — and written to its decimal places. A reading
// exactly halfway between two steps goes to the one further from zero.
// Done in whole numbers (both scaled up until neither has a fraction),
// because 57.03 / 0.02 in floating point is a hair under 2851.5 and
// would round the wrong way.
function snapToResolution(value, resolution) {
  const plain = String(Math.abs(value));
  if (plain.includes('e')) return value.toFixed(resolution.decimals);
  const valueDecimals = plain.includes('.') ? plain.length - plain.indexOf('.') - 1 : 0;
  const scale = 10 ** Math.max(valueDecimals, resolution.decimals);
  const stepUnits = Math.round(resolution.step * scale);
  const valueUnits = Math.round(Math.abs(value) * scale);
  const snapped = (Math.round(valueUnits / stepUnits) * stepUnits) / scale;
  return (value < 0 ? -snapped : snapped).toFixed(resolution.decimals);
}

// Every reading in a UUT Rdg cell (see parseUutAverage for what can
// separate them) snapped to the resolution; the separators, and
// anything that isn't a number, are left as typed.
function snapReadings(text, resolution) {
  return (text || '').replace(/[^,\s/]+/g, (token) => (Number.isFinite(Number(token)) ? snapToResolution(Number(token), resolution) : token));
}

// A certificate table's points, [{ x: reading, y: correction }], sorted
// and one per reading (calc-core.js).
const getSortedPoints = CalcCore.certificatePoints;

// Blank when the field isn't present in the saved scan data, rather
// than printing "undefined" or "null" in the certificate-info row.
function cellText(value) {
  return value ? String(value) : '—';
}

// Same 30/60-day thresholds as app.js's computeDueStatus (duplicated,
// not shared — this file has no module system, same pattern as el()/
// cellText() above) — used for the small inline due-status badge next
// to Cal. Due Date in Calibration info.
function dueStatusBadge(dueDateStr) {
  if (!dueDateStr) return null;
  const dueDate = new Date(dueDateStr);
  if (Number.isNaN(dueDate.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const daysUntil = Math.floor((dueDate - today) / (1000 * 60 * 60 * 24));
  if (daysUntil < 0) return { cls: 'info-dl-due-overdue', text: `Overdue ${Math.abs(daysUntil)}d` };
  if (daysUntil < 30) return { cls: 'info-dl-due-overdue', text: `Due ${daysUntil}d` };
  if (daysUntil < 60) return { cls: 'info-dl-due-aware', text: `Due ${daysUntil}d` };
  return { cls: 'info-dl-due-safe', text: `Valid, ${daysUntil}d` };
}

// --- Tab (worksheet) management ---
// scans.html and interpolate.html are separate static pages, not a
// single-page app — following the sidebar link (or refreshing) fully
// reloads this script, which would otherwise rebuild every tab from
// scratch. TABS_STATE_KEY (history.js) persists the full set of
// worksheets (each one's entered Lab Rdg/UUT Rdg values plus its
// equipment/table/unit selection) through history.js's store, same as
// the shared scan history, so leaving and returning — or reloading —
// restores exactly what was there, tabs and all.
//
// Worksheets are filed under customer folders (history.js's
// CUSTOMERS_KEY): each one carries the customerId of the folder it was
// created in, the tab strip shows only the worksheets of the folder
// that's open, and "+" adds to that folder. A null customerId is the
// unfiled folder — which is where every worksheet from before folders
// existed sits.

// Legacy single-worksheet key from before tabs existed — migrated into
// the new multi-tab schema (as a lone "Tab 1") the first time this page
// loads after the upgrade.
const LEGACY_STATE_KEY = 'certqr:interpState';

const tabStripEl = document.getElementById('tab-strip-tabs');
const addTabBtn = document.getElementById('add-tab-btn');
const tabPanelsEl = document.getElementById('tab-panels');
const tabTemplate = document.getElementById('tab-panel-template');
const customerSelect = document.getElementById('customer-select');
const customerAddBtn = document.getElementById('customer-add');
const customerRenameBtn = document.getElementById('customer-rename');
const customerDeleteBtn = document.getElementById('customer-delete');

let tabInstances = []; // [{ id, root, chipEl, api, customerId }]
let activeTabId = null;
let activeCustomerId = null; // the folder that's open; null = unfiled

function makeTabId() {
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function loadTabsState() {
  const parsed = readStore(TABS_STATE_KEY, null);
  if (parsed && Array.isArray(parsed.tabs) && parsed.tabs.length > 0) return parsed;
  // LEGACY_STATE_KEY predates both tabs and history.js's store — it was
  // never migrated into TABS_STATE_KEY's entry there, so this one-time
  // fallback still reads straight from localStorage.
  try {
    const legacyRaw = localStorage.getItem(LEGACY_STATE_KEY);
    const legacy = legacyRaw ? JSON.parse(legacyRaw) : null;
    if (legacy) return { activeTabId: null, tabs: [{ id: makeTabId(), ...legacy }] };
  } catch {
    // fall through to "no saved state"
  }
  return null;
}

function folderTabs(customerId) {
  return tabInstances.filter((t) => t.customerId === customerId);
}

function saveTabsState() {
  const tabs = tabInstances.map((t) => ({ id: t.id, customerId: t.customerId, ...t.api.getState() }));
  writeStore(TABS_STATE_KEY, { activeTabId, activeCustomerId, tabs });
  // Cheap enough to redo on every change (a handful of tabs, each just a
  // DOM-value read via getState()) — keeps a tab's chip label in sync
  // the moment Save renames it, without a separate "label changed" path.
  renderTabStrip();
  // Same story for the scan section's collapsed/expanded state — this
  // is every worksheet's onChange callback, so it fires on a scan, a
  // manual equipment selection, or a tab switch alike.
  updateScanSectionState();
}

// A tab's chip shows "Tab N" until it's been saved at least once, then
// switches to its saved UUT label (formatUutLabel, history.js) — see
// the Save button handler in createTabPanel below.
function tabLabel(tab, index) {
  const state = tab.api.getState();
  if (state.savedAtLeastOnce) {
    const label = formatUutLabel(state.uutModel, state.uutSerial);
    if (label) return label;
  }
  return `Tab ${index + 1}`;
}

// Only the open folder's worksheets get a chip; N in "Tab N" counts
// within that folder.
function renderTabStrip() {
  tabStripEl.innerHTML = '';
  const visible = folderTabs(activeCustomerId);
  visible.forEach((tab, index) => {
    const chip = el('button', 'tab-chip' + (tab.id === activeTabId ? ' active' : ''));
    chip.type = 'button';
    chip.appendChild(el('span', null, tabLabel(tab, index)));
    // Something to decide in it (askWhenItSuits asks once it's open).
    if (tab.api.antItem.hasDifferences()) {
      chip.classList.add('tab-chip-ask');
      chip.title = 'A.N.T has something different from what was keyed in';
    }
    if (visible.length > 1) {
      const closeBtn = el('span', 'tab-chip-close');
      closeBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="5" y1="5" x2="19" y2="19"/><line x1="19" y1="5" x2="5" y2="19"/></svg>';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeTab(tab.id);
      });
      chip.appendChild(closeBtn);
    }
    chip.addEventListener('click', () => setActiveTab(tab.id));
    tab.chipEl = chip;
    tabStripEl.appendChild(chip);
  });
}

function setActiveTab(id) {
  if (id === activeTabId) return;
  const previous = tabInstances.find((t) => t.id === activeTabId);
  if (previous) {
    previous.root.classList.add('hidden');
    if (previous.chipEl) previous.chipEl.classList.remove('active');
  }
  const next = tabInstances.find((t) => t.id === id);
  if (!next) return;
  activeTabId = id;
  next.root.classList.remove('hidden');
  if (next.chipEl) next.chipEl.classList.add('active');
  scanForceExpanded = false;
  saveTabsState();
  askWhenItSuits();
}

// A new worksheet goes into whichever folder is open.
// The type a worksheet started now is given: with Settings on
// "Worksheet", the template last worked on (the first of them, to begin
// with); on "Unofficial record", none — the simple table. Templates are
// added by an admin (Settings → Worksheet templates); with none yet,
// a worksheet is the simple table until there is one.
const LAST_WORKSHEET_TYPE_KEY = 'certqr:lastWorksheetType';

function defaultWorksheetType() {
  if (loadSettings().recordMode !== 'worksheet') return '';
  const templates = loadWorksheetTemplates();
  let last = null;
  try {
    last = localStorage.getItem(LAST_WORKSHEET_TYPE_KEY);
  } catch {
    last = null;
  }
  if (templates.some((t) => t.id === last)) return last;
  return templates.length > 0 ? templates[0].id : '';
}

// `initialState` with no worksheetType in it is a worksheet being
// started; one being brought back (a saved record opened again) says
// what it is, the simple table included.
function addTab(initialState) {
  if (!initialState || !('worksheetType' in initialState)) initialState = { ...(initialState || {}), worksheetType: defaultWorksheetType() };
  const id = makeTabId();
  const root = tabTemplate.content.firstElementChild.cloneNode(true);
  root.classList.add('hidden');
  tabPanelsEl.appendChild(root);
  const api = createTabPanel(id, root, initialState, saveTabsState);
  tabInstances.push({ id, root, chipEl: null, api, customerId: activeCustomerId });
  renderTabStrip();
  setActiveTab(id);
  saveTabsState();
  return id;
}

function removeTab(id) {
  const removed = tabInstances.find((t) => t.id === id);
  if (!removed) return;
  const folderIndex = folderTabs(removed.customerId).indexOf(removed);
  const photoIds = worksheetPhotoIds(removed.api.getState());
  tabInstances.splice(tabInstances.indexOf(removed), 1);
  removed.root.remove();

  const siblings = folderTabs(removed.customerId);
  if (siblings.length === 0) {
    // Never leave a folder with zero worksheets.
    addTab(null);
  } else if (activeTabId === id) {
    activeTabId = null; // force setActiveTab below to actually switch
    setActiveTab(siblings[Math.min(folderIndex, siblings.length - 1)].id);
  } else {
    saveTabsState();
  }
  // After the save above, so a photo this worksheet shared with nothing
  // else is seen as let go of.
  deleteUnusedPhotos(photoIds);
}

addTabBtn.addEventListener('click', () => addTab(null));

// --- Customer folders ---
function renderCustomerSelect() {
  customerSelect.innerHTML = '';
  customerSelect.appendChild(el('option', null, UNFILED_LABEL)).value = '';
  loadCustomers()
    .slice()
    .sort((x, y) => x.name.localeCompare(y.name))
    .forEach((customer) => {
      customerSelect.appendChild(el('option', null, customer.name)).value = customer.id;
    });
  customerSelect.value = activeCustomerId || '';
  // The unfiled folder isn't one that can be renamed or deleted.
  customerRenameBtn.disabled = activeCustomerId === null;
  customerDeleteBtn.disabled = activeCustomerId === null;
}

// Opens a folder: its worksheets take over the tab strip. One that has
// none yet is given a blank worksheet to start on.
function setActiveCustomer(customerId) {
  activeCustomerId = customerId;
  renderCustomerSelect();
  const inFolder = folderTabs(customerId);
  if (inFolder.length === 0) {
    addTab(null);
  } else if (inFolder.some((t) => t.id === activeTabId)) {
    saveTabsState();
  } else {
    setActiveTab(inFolder[0].id);
  }
}

// Asks for a folder name. Null if that was cancelled, left blank, or is
// the name of another folder (which gets its own message).
function askCustomerName(message, currentName) {
  const answer = window.prompt(message, currentName || '');
  if (answer === null) return null;
  const name = answer.trim();
  if (!name) return null;
  const taken = loadCustomers().some((c) => c.name !== currentName && c.name.toLowerCase() === name.toLowerCase());
  if (taken) {
    window.alert(`There is already a folder called "${name}".`);
    return null;
  }
  return name;
}

customerSelect.addEventListener('change', () => setActiveCustomer(customerSelect.value || null));

customerAddBtn.addEventListener('click', () => {
  const name = askCustomerName('Customer name for the new folder:');
  if (!name) return;
  const customer = { id: `cust-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, name };
  saveCustomers([...loadCustomers(), customer]);
  setActiveCustomer(customer.id);
});

customerRenameBtn.addEventListener('click', () => {
  const current = loadCustomers().find((c) => c.id === activeCustomerId);
  if (!current) return;
  const name = askCustomerName('Rename this customer folder:', current.name);
  if (!name) return;
  saveCustomers(loadCustomers().map((c) => (c.id === current.id ? { ...c, name } : c)));
  renderCustomerSelect();
});

// The folder goes; what's in it doesn't. Its open worksheets move to
// the unfiled folder, and records saved from it keep the customer name
// they were saved with.
customerDeleteBtn.addEventListener('click', () => {
  const current = loadCustomers().find((c) => c.id === activeCustomerId);
  if (!current) return;
  if (!window.confirm(`Delete the folder "${current.name}"?\n\nIts open worksheets move to "${UNFILED_LABEL}". Records already saved under it are kept.`)) return;
  folderTabs(current.id).forEach((tab) => {
    tab.customerId = null;
  });
  saveCustomers(loadCustomers().filter((c) => c.id !== current.id));
  setActiveCustomer(null);
});

// What a record saved from this worksheet is filed under — the folder's
// name goes along with its id, so the record still says whose it was if
// the folder is deleted later.
function tabCustomerFields(tabId) {
  const tab = tabInstances.find((t) => t.id === tabId);
  const customer = tab && tab.customerId ? loadCustomers().find((c) => c.id === tab.customerId) : null;
  return { customerId: customer ? customer.id : null, customerName: customer ? customer.name : null };
}

// Today, as a date input wants it (the local date, not UTC's).
function todayDateValue() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// --- Per-tab worksheet factory ---
// Everything below used to be page-global state and document.getElementById
// lookups; now scoped to one cloned copy of #tab-panel-template so any
// number of worksheets can run side by side without clobbering each
// other's DOM or state. `root` is that clone; `persist` is called after
// anything the worksheet does that should be saved.
//
// A worksheet holds one or more reading tables (createReadingTable,
// inside) — each its own interpolation table, read against one
// scope/unit table of one of the equipment's certificates and marked as
// taken before or after the UUT was adjusted. What all of them share
// lives at this level: the reference equipment, the UUT's details, the
// remarks.
const readingTableTemplate = document.getElementById('reading-table-template');

function createTabPanel(id, root, initialState, persist) {
  const q = (role) => root.querySelector(`[data-role="${role}"]`);

  // What everything below calls after a change. The change is saved,
  // and it may also have changed what a photo is a photo of — a reading
  // retyped, a row or table removed above it, the UUT given its name —
  // so once things have been still for a moment the photo files are
  // renamed to match (photos.js's renamePhoto; only the Android app has
  // files to rename).
  let photoNamesTimer = null;
  function syncPhotoNames() {
    const state = getState();
    worksheetPhotoNames(state, formatUutLabel(state.uutModel, state.uutSerial))
      .forEach((photo) => renamePhoto(photo.id, photo.name));
  }
  // A template's uncertainty budgets, worked out again (once per frame)
  // after their tables change.
  let budgetFrame = 0;
  function scheduleBudgets() {
    if (budgetFrame) return;
    budgetFrame = requestAnimationFrame(() => {
      budgetFrame = 0;
      questionViews.forEach((view) => { if (view.refresh) view.refresh(); });
    });
  }
  // The template's answers as kept: a budget's worked out as it is now.
  function currentTemplateAnswers() {
    questionViews.forEach((view) => { if (view.refresh) templateAnswers[view.item.id] = view.getValue(); });
    return { ...templateAnswers };
  }

  // The customer's equipment this worksheet is for, once its sticker has
  // been scanned: the top of UUT info (ant-item.js), set up at the end of
  // this function. `filling`: it's putting several details in their boxes,
  // which counts as one change.
  let antItem = null;
  let filling = false;

  function onChange() {
    if (filling) return;
    scheduleBudgets();
    refreshSummaries();
    persist();
    clearTimeout(photoNamesTimer);
    photoNamesTimer = setTimeout(syncPhotoNames, 800);
    if (antItem) antItem.noteTyping();
  }

  const equipmentSelect = q('equipment-select');
  const noScansNote = q('no-scans-note');
  const equipmentDescCell = q('equipment-desc');
  const equipmentCertsCell = q('equipment-certs');
  const uutModelInput = q('uut-model');
  const uutSerialInput = q('uut-serial');
  const uutTagInput = q('uut-tag');
  const uutMakerInput = q('uut-maker');
  const uutRangeInput = q('uut-range');
  const uutResolutionInput = q('uut-resolution');
  const remarksInput = q('remarks');
  const tablesEl = q('tables');
  const pagerEl = q('table-pager');
  const pagerLabel = q('pager-label');
  const pagerDots = q('pager-dots');
  const pagerPrev = q('pager-prev');
  const pagerNext = q('pager-next');
  const addTableBtn = q('add-table');
  const saveBtn = q('save-btn');
  const saveStatus = q('save-status');
  const saveLabel = q('save-label');
  const saveNewBtn = q('save-new-btn');
  const resultChip = q('result-chip');
  const calDateInput = q('cal-date');
  const technicianInput = q('technician');
  const ambientTempInput = q('ambient-temp');
  const ambientHumidityInput = q('ambient-humidity');
  const ambientPressureInput = q('ambient-pressure');
  const endTempInput = q('end-temp');
  const endHumidityInput = q('end-humidity');
  const endPressureInput = q('end-pressure');
  const typeRow = q('type-row');
  const typeSelect = q('worksheet-type');
  const typeNote = q('type-note');
  const tablesFooter = q('tables-footer');

  // Scale resolution takes a number and nothing else (history.js's
  // restrictInput) — one that's never negative. Set up here, ahead of
  // every other listener on the box, so those only see the cleaned text.
  restrictInput(uutResolutionInput, (text) => cleanNumberText(text, false));
  // So do the two ambient readings; a temperature can be below zero.
  restrictInput(ambientTempInput, (text) => cleanNumberText(text, true));
  restrictInput(ambientHumidityInput, (text) => cleanNumberText(text, false));
  restrictInput(ambientPressureInput, (text) => cleanNumberText(text, false));
  // And the room's conditions once the job is done.
  restrictInput(endTempInput, (text) => cleanNumberText(text, true));
  restrictInput(endHumidityInput, (text) => cleanNumberText(text, false));
  restrictInput(endPressureInput, (text) => cleanNumberText(text, false));

  // The saved record this worksheet is the working copy of, once it has
  // been saved (or was opened from one): Save then writes over that
  // record instead of adding another beside it.
  let recordId = initialState && initialState.recordId ? initialState.recordId : null;
  // The reference equipment, by its ID (null: none chosen) — not by a
  // place in the list of scans, which shifts whenever one is added.
  // Equipment can have more than one certificate on the go, all of
  // them on its label, so which certificate a reading is corrected by
  // is chosen table by table (createReadingTable), not here.
  let selectedEquipmentId = null;
  // Which worksheet template this is made from — the id of one of
  // history.js's worksheet templates — or '' for an unofficial record,
  // with the simple table. A template's worksheet is the whole form:
  // its sections and questions, and a reading table for each of its
  // calibration tables (worksheet-templates.js), in the form's order.
  //
  // Settings decides which of the two the page makes, and a worksheet
  // with nothing in it yet simply follows Settings: it is made over as
  // what the page now makes. One that has readings or answers is never
  // made over behind the user's back — it keeps what it has (and, with
  // Settings on "Worksheet", is offered the templates to choose from).
  //
  // The worksheet keeps a copy of its template (without pictures), so
  // that one removed by an admin while the job is under way can still
  // be finished; while it's in the list, the list's version is used.
  const templateCopy = initialState && initialState.template && initialState.template.form && Array.isArray(initialState.template.form.items) ? initialState.template : null;
  const templateFor = (typeId) => findWorksheetTemplate(typeId) || (templateCopy && templateCopy.id === typeId ? templateCopy : null);
  let worksheetType = initialState && templateFor(initialState.worksheetType) ? initialState.worksheetType : '';
  // The template's answers to its questions that aren't tables, by
  // the question's id (a table's readings are its reading table's).
  let templateAnswers = initialState && initialState.templateAnswers && typeof initialState.templateAnswers === 'object' ? { ...initialState.templateAnswers } : {};
  const isAnswer = (value) => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0);
  const hasAnswers = () => Object.values(templateAnswers).some(isAnswer);
  const worksheetMode = loadSettings().recordMode === 'worksheet';
  const startsBlank = !hasAnswers() && worksheetTables(initialState).every((table) => (table && Array.isArray(table.rows) ? table.rows : []).every(isBlankRow));
  const typeAsSaved = worksheetType;
  if (startsBlank && worksheetMode && worksheetType === '') worksheetType = defaultWorksheetType();
  if (startsBlank && !worksheetMode) worksheetType = '';
  // Made over: its empty rows are not kept, so that it starts with as
  // many as a new one of its kind does.
  const madeOver = worksheetType !== typeAsSaved;
  if (madeOver) templateAnswers = {};
  // The template itself (null: the simple table).
  let template = templateFor(worksheetType);
  // A template's questions that aren't tables, as on the page
  // (WorksheetTemplates.createQuestion), in the form's order.
  const questionViews = [];
  // Whether there's anything in one of them, finished or not. A budget works
  // itself out: only the values typed into it count.
  const isAnswered = (view) => isAnswer(view.refresh ? Object.values(view.getValue().typed).filter(isAnswer) : view.getValue());
  // The one certificate the whole worksheet was made with, for a
  // worksheet from before that choice moved to its tables: what its
  // tables start on.
  const inheritedCert = initialState && initialState.equipmentCert != null ? initialState.equipmentCert : null;
  // Flips true the first time this worksheet is Saved — once true, the
  // tab's chip label switches from "Tab N" to its UUT model/serial (see
  // tabLabel() above) and stays that way even if the fields are cleared.
  let hasSavedRecord = false;
  // The record this worksheet saves over is someone else's, and the
  // person signed in gave their password to edit it (history.js's
  // confirmOthersRecord): the entry that goes in the record's edits,
  // once. Null until then — saving over it asks for the password first.
  let othersEdit = initialState && initialState.othersEdit ? initialState.othersEdit : null;
  // This worksheet's reading tables, in the order they're on the page —
  // what createReadingTable returns for each.
  const tables = [];

  // Every certificate held for the worksheet's equipment, each with its
  // own tables — history.js's heldCertificates: those on its latest
  // label first, then any that are only on an earlier one.
  function equipmentCertificates() {
    return selectedEquipmentId === null ? [] : heldCertificates(selectedEquipmentId);
  }

  // One of them, by its certificate number, or null.
  function certificateEntry(cert) {
    return equipmentCertificates().find((entry) => entry.cert === cert) || null;
  }

  // What the equipment is, as its most recent scan describes it.
  function equipmentName() {
    const scan = selectedEquipmentId === null ? null : loadHistory().find((entry) => entry.id === selectedEquipmentId);
    return scan ? scan.name || '' : '';
  }
  // The certificate a table starts on: the first of them that is still
  // within its due date. Null if there is none.
  function defaultCertificate() {
    const usable = equipmentCertificates().find((entry) => !isCalibrationDue(entry.due));
    return usable ? usable.cert : null;
  }

  // One dropdown option per distinct Equipment ID, in the order each
  // was last scanned. Re-selects selectedEquipmentId, so calling this
  // again after another tab (or this one) adds a scan doesn't lose this
  // tab's selection. Equipment with every certificate past its due date
  // is listed but can't be picked — except by the worksheet that
  // already has it.
  function populateEquipmentSelect() {
    const entries = loadHistory();
    equipmentSelect.innerHTML = '';
    equipmentSelect.appendChild(el('option', null, '— Select —')).value = '';

    if (entries.length === 0) {
      noScansNote.classList.remove('hidden');
      equipmentSelect.disabled = true;
      return;
    }
    noScansNote.classList.add('hidden');
    equipmentSelect.disabled = false;

    // ID → whether any certificate of it, on any scan, is still good.
    const usable = new Map();
    entries.forEach((entry) => {
      if (!entry.id) return;
      usable.set(entry.id, Boolean(usable.get(entry.id)) || hasValidCertificate(entry));
    });
    usable.forEach((good, equipmentId) => {
      const opt = el('option', null, `${equipmentId}${good ? '' : ' (calibration due)'}`);
      opt.value = equipmentId;
      opt.disabled = !good && equipmentId !== selectedEquipmentId;
      equipmentSelect.appendChild(opt);
    });
    equipmentSelect.value = selectedEquipmentId !== null && usable.has(selectedEquipmentId) ? selectedEquipmentId : '';
  }

  // What Calibration info says about the equipment: its description,
  // and a line for each certificate held for it — number, due date and
  // how that stands, traceability. Those are what each table has to
  // choose from.
  function renderEquipmentInfo() {
    const certificates = equipmentCertificates();
    equipmentDescCell.textContent = cellText(equipmentName());
    equipmentCertsCell.innerHTML = '';
    if (certificates.length === 0) {
      equipmentCertsCell.textContent = '—';
      return;
    }
    certificates.forEach((entry) => {
      const line = el('div', 'cert-line');
      line.appendChild(el('span', 'cert-line-no', entry.cert || '(no certificate no.)'));
      const details = [entry.due ? `due ${entry.due}` : '', entry.trace].filter(Boolean).join(' · ');
      if (details) line.appendChild(el('span', 'cert-line-meta', details));
      const badge = dueStatusBadge(entry.due);
      if (badge) line.appendChild(el('span', `info-dl-due ${badge.cls}`, `· ${badge.text}`));
      equipmentCertsCell.appendChild(line);
    });
  }

  // Other equipment was picked from the dropdown: every reading table
  // starts over on it — its newest good certificate, and that
  // certificate's first scope/unit table.
  function updateEquipment() {
    selectedEquipmentId = equipmentSelect.value !== '' ? equipmentSelect.value : null;
    renderEquipmentInfo();
    const cert = defaultCertificate();
    tables.forEach((table) => table.useCertificate(cert));
  }
  equipmentSelect.addEventListener('change', () => { updateEquipment(); onChange(); });
  // A scan made just now — in this tab or another — only lands in
  // history at that moment, so refresh the option list right before the
  // dropdown opens rather than risk it going stale.
  equipmentSelect.addEventListener('mousedown', () => populateEquipmentSelect());
  equipmentSelect.addEventListener('focus', () => populateEquipmentSelect());
  uutModelInput.addEventListener('input', () => onChange());
  uutSerialInput.addEventListener('input', () => onChange());
  // Tag No., Maker and Range describe the UUT and nothing more, and
  // Remarks is whatever the user wants noted about the job — free text
  // that's kept with the worksheet and its saved record, not read by
  // any of the calculations below.
  // Calibration date, technician and the ambient readings are details
  // of the job in the same way: kept, shown, and nothing more.
  // SR (scale resolution) is the exception. It's what Correction Rdg is
  // rounded to, so the rows are worked out again as it's typed — which
  // has to happen before the change is passed on, for the summaries to
  // be of the new figures.
  uutResolutionInput.addEventListener('input', () => recomputeAllRows());
  [uutTagInput, uutMakerInput, uutRangeInput, uutResolutionInput, remarksInput, calDateInput, technicianInput, ambientTempInput, ambientHumidityInput, ambientPressureInput, endTempInput, endHumidityInput, endPressureInput].forEach((input) => {
    input.addEventListener('input', () => onChange());
  });
  // SR (scale resolution) is also what the keyed-in UUT readings are
  // held to: every row's UUT Rdg is moved to the nearest multiple of it
  // (see applyResolution in addRow). On `change` — once the field is
  // left — not on every keystroke: typing "0.02" passes through "0.0"
  // and "0" on the way, and a reading rounded to one of those is gone.
  uutResolutionInput.addEventListener('change', () => {
    tables.forEach((table) => table.applyResolution());
    recomputeAllRows();
    onChange();
  });

  function recomputeAllRows() {
    tables.forEach((table) => table.recompute());
  }

  // --- Sections that fold ---
  // Calibration info, UUT info, Calibration details, End of job and Remarks each
  // fold away under their heading, leaving a line that says what's in
  // them — a worksheet on a phone is a long scroll otherwise. (Reading
  // tables fold the same way, each keeping its own state.) Which are
  // folded is kept with the worksheet.
  const foldedSections = new Set(initialState && Array.isArray(initialState.collapsed) ? initialState.collapsed : []);
  const sectionSyncs = [];

  function setUpFold(key, summarise) {
    const section = root.querySelector(`[data-section="${key}"]`);
    const button = section.querySelector('[data-role="fold"]');
    const summary = section.querySelector('[data-role="fold-summary"]');
    const sync = () => {
      const folded = foldedSections.has(key);
      section.classList.toggle('section-collapsed', folded);
      button.setAttribute('aria-expanded', String(!folded));
      summary.textContent = folded ? summarise() : '';
    };
    button.addEventListener('click', () => {
      if (foldedSections.has(key)) foldedSections.delete(key);
      else foldedSections.add(key);
      onChange();
    });
    sectionSyncs.push(sync);
  }
  // Folded, Calibration info names the equipment and the certificates
  // its tables are actually read against.
  setUpFold('reference', () => {
    if (selectedEquipmentId === null) return 'nothing selected';
    const certs = [];
    tables.forEach((table) => {
      const cert = table.getCertificate();
      if (cert && !certs.includes(cert)) certs.push(cert);
    });
    return [selectedEquipmentId, certs.join(', ')].filter(Boolean).join(' · ');
  });
  setUpFold('uut', () => [formatUutLabel(uutModelInput.value, uutSerialInput.value), antItem && antItem.summary()].filter(Boolean).join(' · ') || 'not filled in');
  setUpFold('details', () => [calDateInput.value, technicianInput.value.trim()].filter(Boolean).join(' · ') || 'not filled in');
  setUpFold('end', () => [
    endTempInput.value && `${endTempInput.value} °C`,
    endHumidityInput.value && `${endHumidityInput.value} %RH`,
    endPressureInput.value && `${endPressureInput.value} hPa`,
  ].filter(Boolean).join(' · ') || 'not filled in');
  setUpFold('remarks', () => {
    const text = remarksInput.value.trim();
    if (!text) return 'none';
    return text.length > 60 ? `${text.slice(0, 60)}…` : text;
  });

  // --- The worksheet at a glance ---
  // How it stands overall, from every table's rows: failed if any
  // reading is out of tolerance, passed if readings were judged and
  // none is, nothing to say while there's no accuracy to judge by.
  function worksheetVerdict() {
    let judged = 0;
    let failed = 0;
    tables.forEach((table) => {
      const verdicts = table.getVerdicts();
      judged += verdicts.judged;
      failed += verdicts.failed;
    });
    return { judged, failed, result: failed > 0 ? 'fail' : judged > 0 ? 'pass' : '' };
  }

  // Whether the record this worksheet was saved as is still there to
  // be saved over — it may have been deleted on the Records page since.
  function linkedRecord() {
    return recordId ? loadUutDatabase().find((record) => record && record.id === recordId) || null : null;
  }

  // Everything on the page that's a summary of something else: the
  // folded sections' lines, the result beside Save, and what Save will
  // do. Redone after every change (see onChange).
  function refreshSummaries() {
    syncPager();
    sectionSyncs.forEach((sync) => sync());
    tables.forEach((table) => table.refreshSummary());
    const verdict = worksheetVerdict();
    resultChip.className = `result-chip${verdict.result ? ` result-chip-${verdict.result}` : ' hidden'}`;
    if (verdict.result === 'fail') resultChip.textContent = `Fail — ${verdict.failed} of ${verdict.judged} reading${verdict.judged === 1 ? '' : 's'} out of tolerance`;
    else if (verdict.result === 'pass') resultChip.textContent = `Pass — ${verdict.judged} reading${verdict.judged === 1 ? '' : 's'} within tolerance`;
    else resultChip.textContent = '';
    const linked = Boolean(linkedRecord());
    saveLabel.textContent = linked ? 'Update record' : 'Save worksheet';
    saveNewBtn.classList.toggle('hidden', !linked);
  }

  // --- Reading tables ---
  // One table of readings: a clone of #reading-table-template with its
  // own certificate, scope/unit table, UUT unit, before/after-adjust
  // mark and rows. `tableState` is what its getState() returned last
  // time ({ cert, tableIndex, uutUnit, stage, tolType, tolPct, tolFs,
  // tolAdd, rows }), or just part of that for a table being added now;
  // null starts a blank one. `tplItem` is the template's calibration
  // table this one is (a question of the form, with its `table`), or
  // null for the simple table: then its rows are the template's columns
  // (worksheet-templates.js's createTemplateRows), and it has the
  // template's own tolerance columns rather than an accuracy setting.
  function createReadingTable(tableState, tplItem) {
    const section = readingTableTemplate.content.firstElementChild.cloneNode(true);
    const tq = (role) => section.querySelector(`[data-role="${role}"]`);

    const titleEl = tq('table-title');
    const stageChip = tq('stage-chip');
    const removeTableBtn = tq('remove-table');
    const foldBtn = tq('fold');
    const foldSummary = tq('fold-summary');
    const certSelect = tq('cert-select');
    const stageRow = section.querySelector('.stage-row');
    const setupEl = tq('table-setup');
    const certGrid = tq('cert-grid');
    const accuracyGrid = tq('accuracy-grid');
    // A template's table: its rows (createTemplateRows), once built.
    let tplRows = null;
    // The unit of the certificate table in use, as the certificate
    // gives it — for a layout's headings when it is one this page
    // can't convert.
    let scopeUnit = '';
    const tableSelect = tq('table-select');
    const uutUnitRow = tq('uut-unit-row');
    const uutUnitSelect = tq('uut-unit-select');
    const uutUnitNote = tq('uut-unit-note');
    const stageBoxes = { before: tq('stage-before'), after: tq('stage-after') };
    const tolTypeSelect = tq('tol-type');
    const tolPctInput = tq('tol-pct');
    const tolPctRow = tq('tol-pct-row');
    const tolFsInput = tq('tol-fs');
    const tolFsRow = tq('tol-fs-row');
    const tolAddInput = tq('tol-add');
    const labRdgHeader = tq('lab-rdg-header');
    const uutRdgHeader = tq('uut-rdg-header');
    const interpTbody = tq('interp-tbody');
    const addRowBtn = tq('add-row');

    // currentPoints: [{x, y}], sorted ascending by x, de-duplicated — the
    // chosen reference table's points with x (Lab Rdg) converted into
    // the selected UUT unit; y (Correction) is always left as recorded
    // on the certificate. [] when nothing's selected.
    let currentPoints = [];
    // activeUnitInfo describes the reference table currently in play:
    // nativeUnit/category as detected from table.unit, plus rawPoints —
    // the same points as currentPoints but with x still in the
    // certificate's original unit, so switching the UUT unit dropdown can
    // re-derive currentPoints without re-reading the table.
    let activeUnitInfo = { nativeUnit: null, category: null };
    let rawPoints = [];
    // The certificate's expanded uncertainties, [{ x, u }], the same way:
    // in the certificate's unit, and with x converted (for a budget).
    let rawUPoints = [];
    let currentUPoints = [];
    // Whether these readings were taken before the UUT was adjusted or
    // after — "as found" and "as left". ADJUST_STAGES (history.js) has
    // the values. It is always one or the other, and "before" unless
    // "after" has been chosen: that's what a first set of readings is.
    // So a table that comes with no mark — new, saved when a table
    // could be left unmarked, or from a layout that has no use for
    // one — is "before".
    let stage = tableState && ADJUST_STAGES[tableState.stage] ? tableState.stage : 'before';
    // A template's table says what it is in its own title and columns:
    // no mark on the table as a whole.
    if (tplItem) stage = '';
    let title = '';
    // Folded away, a table is its heading and a line of what's in it.
    let folded = Boolean(tableState && tableState.collapsed);

    // The certificate these readings are corrected by: one of those
    // held for the worksheet's equipment, by its number (null: none
    // chosen). By number, not by its place in the list — that moves as
    // scans are added, and the scan itself can go missing and come back.
    let selectedCert = null;
    // The certificate numbers the picker's options stand for, in order.
    let certOptions = [];

    function certEntry() {
      return selectedCert === null ? null : certificateEntry(selectedCert);
    }

    // One option per certificate held for the equipment, those on its
    // latest label first. One past its due date is listed but can't be
    // picked — except by the table that is already on it, which is how
    // a worksheet stays tied to the certificate it was made with. Like
    // the scope picker below, it is there even with one to pick from:
    // it is also what says which certificate this table is read against.
    function populateCertSelect() {
      const certificates = equipmentCertificates();
      certSelect.innerHTML = '';
      certOptions = certificates.map((entry) => entry.cert);
      if (certificates.length === 0) {
        certSelect.appendChild(el('option', null, selectedEquipmentId === null ? '— Select equipment first —' : 'No certificate among the scans')).value = '';
        certSelect.disabled = true;
        return;
      }
      certSelect.disabled = false;
      const mineIndex = certOptions.indexOf(selectedCert);
      if (mineIndex < 0) certSelect.appendChild(el('option', null, '— Select —')).value = '';
      certificates.forEach((entry, index) => {
        const due = isCalibrationDue(entry.due);
        const opt = el('option', null, `${entry.cert || '(no certificate no.)'}${due ? ' (calibration due)' : ''}`);
        opt.value = String(index);
        opt.disabled = due && index !== mineIndex;
        certSelect.appendChild(opt);
      });
      certSelect.value = mineIndex < 0 ? '' : String(mineIndex);
    }

    // The picker is always there, even with one scope/unit table to
    // pick from — it's also what says which one this table is read
    // against.
    function populateTableSelect(entry) {
      tableSelect.innerHTML = '';
      const scopeTables = entry && Array.isArray(entry.tables) ? entry.tables : [];
      if (scopeTables.length === 0) {
        const why = entry ? 'No tables in this certificate' : selectedEquipmentId === null ? '— Select equipment first —' : '— Select a certificate first —';
        tableSelect.appendChild(el('option', null, why)).value = '';
        tableSelect.disabled = true;
        return;
      }
      tableSelect.disabled = false;
      scopeTables.forEach((table, index) => {
        const label = [table.scope, table.unit].filter(Boolean).join(' · ') || `Table ${index + 1}`;
        const opt = el('option', null, label);
        opt.value = String(index);
        tableSelect.appendChild(opt);
      });
    }
    // Rebuilds the UUT unit dropdown for the currently selected reference
    // table. Only Pressure, Temperature, Current and Voltage units are
    // supported — anything else (or a table.unit we don't recognize)
    // disables the dropdown and falls back to using Lab Rdg exactly as
    // recorded on the certificate.
    function populateUutUnitSelect(table) {
      uutUnitSelect.innerHTML = '';
      const nativeUnit = table ? normalizeUnit(table.unit) : null;
      const category = nativeUnit ? unitCategory(nativeUnit) : null;
      activeUnitInfo = { nativeUnit, category };

      if (!table) {
        uutUnitRow.classList.add('hidden');
        return;
      }

      if (!category) {
        uutUnitSelect.appendChild(el('option', null, 'No conversion available')).value = '';
        uutUnitSelect.disabled = true;
        uutUnitRow.classList.remove('hidden');
        uutUnitNote.classList.remove('hidden');
        return;
      }

      uutUnitNote.classList.add('hidden');
      uutUnitRow.classList.remove('hidden');
      uutUnitSelect.disabled = false;
      const units = UNITS_BY_CATEGORY[category] || [];
      units.forEach((unit) => {
        const opt = el('option', null, unit);
        opt.value = unit;
        uutUnitSelect.appendChild(opt);
      });
      // Default to the certificate's own unit — no conversion until the
      // user deliberately picks a different UUT unit.
      uutUnitSelect.value = nativeUnit;
    }

    // Re-derives currentPoints (and the Lab Rdg/UUT Rdg column headers)
    // from rawPoints + the currently selected UUT unit. Correction (y) is
    // never touched here — only Lab Rdg (x) moves between units. UUT Rdg
    // is measured directly in the selected UUT unit (that's the whole
    // point of the dropdown), so its header tracks the same targetUnit.
    function applyUnitConversion() {
      const targetUnit = uutUnitSelect.value || activeUnitInfo.nativeUnit;
      if (activeUnitInfo.category && targetUnit) {
        currentPoints = rawPoints.map((p) => ({
          x: convertUnit(p.x, activeUnitInfo.nativeUnit, targetUnit, activeUnitInfo.category),
          y: p.y,
        }));
        currentUPoints = rawUPoints.map((p) => ({
          x: convertUnit(p.x, activeUnitInfo.nativeUnit, targetUnit, activeUnitInfo.category),
          u: p.u,
        }));
        labRdgHeader.textContent = `Lab Rdg (${targetUnit})`;
        uutRdgHeader.textContent = `UUT Rdg (${targetUnit})`;
      } else {
        currentPoints = rawPoints;
        currentUPoints = rawUPoints;
        labRdgHeader.textContent = 'Lab Rdg';
        uutRdgHeader.textContent = 'UUT Rdg';
      }
      if (tplRows) tplRows.setHead();
    }

    // The unit a layout's headings give: the one readings are converted
    // to, or the certificate's own where there is no converting.
    function tableUnit() {
      return (activeUnitInfo.category ? uutUnitSelect.value || activeUnitInfo.nativeUnit : scopeUnit) || '';
    }

    function recomputeRows() {
      Array.from(interpTbody.children).forEach((tr) => tr._recompute && tr._recompute());
      scheduleBudgets();
    }

    // Points this table at its certificate's scope/unit tables.
    // populateTableSelect rebuilds the <option>s from scratch every call,
    // which — with no option marked selected — the browser defaults back
    // to the first. That's correct when the CERTIFICATE just changed (a
    // fresh scope list, start from its first table), but wrong for a
    // same-certificate call — the scope picker's own 'change' handler, or
    // the restore path re-applying a saved tableIndex — where the whole
    // point is to land on a SPECIFIC table. Those pass preserveSelection
    // so the just-set value survives the rebuild.
    function refresh(preserveSelection) {
      const entry = certEntry();
      const preservedIndex = tableSelect.value;
      populateTableSelect(entry);
      let table = null;
      if (entry) {
        if (preserveSelection && preservedIndex !== '' && entry.tables && entry.tables[Number(preservedIndex)]) {
          tableSelect.value = preservedIndex;
        }
        const tableIndex = tableSelect.value !== '' ? Number(tableSelect.value) : 0;
        table = (entry.tables || [])[tableIndex] || null;
      }
      rawPoints = getSortedPoints(table);
      rawUPoints = CalcCore.certificateUncertainties(table);
      scopeUnit = (table && table.unit) || '';
      populateUutUnitSelect(table);
      applyUnitConversion();
      recomputeRows();
    }

    // Reads the table against another certificate (null: none), from
    // that certificate's first scope/unit table.
    function useCertificate(cert) {
      selectedCert = cert;
      populateCertSelect();
      refresh(false);
    }

    certSelect.addEventListener('change', () => {
      useCertificate(certSelect.value !== '' ? certOptions[Number(certSelect.value)] : null);
      onChange();
    });
    // A scan made just now only lands in history at that moment, so the
    // option list is refreshed right before the dropdown opens.
    certSelect.addEventListener('mousedown', () => populateCertSelect());
    certSelect.addEventListener('focus', () => populateCertSelect());
    tableSelect.addEventListener('change', () => { refresh(true); onChange(); });    uutUnitSelect.addEventListener('change', () => {
      applyUnitConversion();
      recomputeRows();
      onChange();
    });

    // Two checkboxes, exactly one ticked: ticking one unticks the other,
    // and unticking "After adjust" goes back to "Before adjust" (which
    // can't itself be unticked — there is nothing else to go back to).
    function syncStage() {
      Object.entries(stageBoxes).forEach(([value, box]) => {
        box.checked = stage === value;
      });
      section.dataset.stage = stage;
      stageChip.textContent = ADJUST_STAGES[stage] || '';
      stageChip.className = `stage-chip${stage ? ` stage-chip-${stage}` : ' hidden'}`;
      if (tplRows) tplRows.setHead();
    }
    Object.entries(stageBoxes).forEach(([value, box]) => {
      box.addEventListener('change', () => {
        stage = box.checked ? value : 'before';
        syncStage();
        onChange();
      });
    });

    // --- Accuracy (± % rdg + fixed / ± % FS + fixed / ± fixed) ---
    // The tolerance this table's readings are judged against. It's the
    // table's own, not the worksheet's: one UUT is often tested over
    // several scopes, each with a different stated accuracy. In the code
    // (and the tol* fields in saved worksheets and records) it keeps the
    // word it was built under, "tolerance".
    // "% rdg" is a percentage of Act Lab Rdg (the reference/lab value at
    // that test point), not the UUT's own reading. Fixed is added on top
    // for both percent types, and is the whole tolerance for "± fixed".
    // A blank Percent or Fixed counts as zero, so either one alone is a
    // tolerance. toleranceLimit() below returns null — and the row stays
    // uncolored rather than reading as a false pass or fail — only when
    // there's nothing to judge by: both blank, or a percent of full scale
    // with no Full scale entered.
    // The three figures take a number and nothing else, never negative
    // (history.js's restrictInput) — set up ahead of the listeners below
    // so those only see the cleaned text.
    [tolPctInput, tolFsInput, tolAddInput].forEach((input) => {
      restrictInput(input, (text) => cleanNumberText(text, false));
    });

    function updateToleranceVisibility() {
      const type = tolTypeSelect.value;
      tolPctRow.classList.toggle('hidden', type === 'fixed');
      tolFsRow.classList.toggle('hidden', type !== 'pct_fs_add');
    }

    function toleranceLimit(actLabRdg) {
      const type = tolTypeSelect.value;
      const add = parseFloat(tolAddInput.value);
      const pct = type === 'fixed' ? NaN : parseFloat(tolPctInput.value);
      if (!Number.isFinite(add) && !Number.isFinite(pct)) return null;
      let limit = Number.isFinite(add) ? Math.abs(add) : 0;
      if (Number.isFinite(pct)) {
        const base = type === 'pct_fs_add' ? parseFloat(tolFsInput.value) : actLabRdg;
        if (!Number.isFinite(base)) return null;
        limit += (Math.abs(pct) / 100) * Math.abs(base);
      }
      return limit;
    }

    tolTypeSelect.addEventListener('change', () => {
      updateToleranceVisibility();
      recomputeRows();
      onChange();
    });
    [tolPctInput, tolFsInput, tolAddInput].forEach((input) => {
      input.addEventListener('input', () => {
        recomputeRows();
        onChange();
      });
    });

    // --- Interpolation + row math ---

    // The certificate's correction at a reading, from the chosen scope
    // table's points in the UUT unit: exact at a point, interpolated
    // between two, refused outside the certificate's range (calc-core.js,
    // the same as Digital Worksheet Designer works it out).
    function interpolateCorrection(labRdg) {
      return CalcCore.correctionAt(currentPoints, labRdg);
    }

    function addRow(labRdgValue, uutRdgValue, photoIds) {
      const tr = document.createElement('tr');

      const labRdgInput = document.createElement('input');
      labRdgInput.type = 'text';
      labRdgInput.inputMode = 'decimal';
      labRdgInput.placeholder = 'Lab rdg';
      // One number, which can be below zero.
      restrictInput(labRdgInput, (text) => cleanNumberText(text, true));
      if (labRdgValue) labRdgInput.value = labRdgValue;
      const labRdgTd = el('td');
      labRdgTd.appendChild(labRdgInput);

      const correctionTd = el('td', 'interp-computed', '—');
      const actLabTd = el('td', 'interp-computed', '—');

      const uutInput = document.createElement('input');
      uutInput.type = 'text';
      // The number keypad, as for Lab rdg. It has no letters to type in
      // the first place, and still has what several readings are kept
      // apart with — a comma or a space.
      uutInput.inputMode = 'decimal';
      uutInput.placeholder = 'UUT rdg';
      // Numbers only, but more than one of them — see parseUutAverage.
      restrictInput(uutInput, cleanReadingsText);
      if (uutRdgValue) uutInput.value = uutRdgValue;
      const uutTd = el('td');
      uutTd.appendChild(uutInput);

      const correctionRdgTd = el('td', 'interp-computed', '—');

      const removeBtn = el('button', 'interp-row-remove');
      removeBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round"><line x1="5" y1="5" x2="19" y2="19"/><line x1="19" y1="5" x2="5" y2="19"/></svg>';
      removeBtn.type = 'button';
      removeBtn.title = 'Remove row';

      const photoBtn = el('button', 'interp-row-photo');
      photoBtn.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.5"/></svg>';
      photoBtn.type = 'button';
      photoBtn.title = 'Add a photo of this reading';
      photoBtn.setAttribute('aria-label', 'Add a photo of this reading');

      const removeTd = el('td', 'interp-row-actions');
      removeTd.append(photoBtn, removeBtn);

      // The photos taken of this reading (photos.js), by id — kept on the
      // row itself, like _recompute below, so collectRowsData() and Save
      // read them from the same place they read the inputs. Each shows as
      // a thumbnail under the row; opening one offers to delete it.
      const photosTd = el('td', 'interp-row-photos');
      tr._photos = [];

      function addRowPhoto(photoId, dataUrl) {
        tr._photos.push(photoId);
        const thumb = buildPhotoThumb(photoId, () => {
          tr._photos = tr._photos.filter((p) => p !== photoId);
          thumb.remove();
          onChange();
          deleteUnusedPhotos([photoId]);
        }, dataUrl);
        photosTd.appendChild(thumb);
      }
      (Array.isArray(photoIds) ? photoIds : []).forEach((photoId) => addRowPhoto(photoId));

      photoBtn.addEventListener('click', () => {
        capturePhoto((photoId, dataUrl) => {
          // The row (or its table) was removed while the camera was
          // open — nothing left to attach the photo to.
          if (!tr.isConnected) {
            deletePhoto(photoId);
            return;
          }
          addRowPhoto(photoId, dataUrl);
          onChange();
        });
      });

      // The photos cell goes on the end: the first six keep the positions
      // style.css (nth-child) and collectRowsData() know them by.
      tr.append(labRdgTd, correctionTd, actLabTd, uutTd, correctionRdgTd, removeTd, photosTd);
      interpTbody.appendChild(tr);

      function recompute() {
        const labRdg = parseFloat(labRdgInput.value);
        const { value: labCorrection, error } = interpolateCorrection(labRdg);

        if (error) {
          correctionTd.textContent = error;
          correctionTd.classList.add('cell-error');
        } else {
          correctionTd.textContent = labCorrection !== null ? formatNumber(labCorrection) : '—';
          correctionTd.classList.remove('cell-error');
        }

        const actLab = Number.isFinite(labRdg) && labCorrection !== null ? labRdg + labCorrection : null;
        actLabTd.textContent = actLab !== null ? formatNumber(actLab) : '—';

        const avgUut = parseUutAverage(uutInput.value);
        // Correction Rdg is given to the UUT's own scale resolution — the
        // nearest step of it — once that's been entered, rather than to
        // however many decimals the arithmetic produces. It's that
        // figure, the one shown, that's judged against the accuracy
        // below, so what's on the page and its verdict always agree.
        // (To 9 places first, to shed the arithmetic's floating tail.)
        const exactCorrection = actLab !== null && avgUut !== null ? actLab - avgUut : null;
        const resolution = parseResolution(uutResolutionInput.value);
        let correctionRdg = exactCorrection;
        let correctionText = exactCorrection !== null ? formatNumber(exactCorrection) : '—';
        if (exactCorrection !== null && resolution) {
          correctionText = snapToResolution(Number(exactCorrection.toFixed(9)), resolution);
          correctionRdg = Number(correctionText);
        }
        correctionRdgTd.textContent = correctionText;

        // Out of tolerance marks the whole row red — tint, edge bar and a
        // label beside the Correction Rdg that's over the limit — along
        // with the UUT reading that put it there. A row that's within
        // tolerance gets a green edge; one with nothing to judge by, none.
        correctionRdgTd.classList.remove('tol-pass', 'tol-fail');
        let outOfTolerance = false;
        if (correctionRdg !== null) {
          const limit = toleranceLimit(actLab);
          if (limit !== null) {
            // The margin is for the arithmetic, not the tolerance: a
            // correction that is exactly the limit can come out of the
            // subtraction a hair over it (55.475 − 55.275 isn't quite 0.2).
            outOfTolerance = Math.abs(correctionRdg) > limit + 1e-9;
            correctionRdgTd.classList.add(outOfTolerance ? 'tol-fail' : 'tol-pass');
          }
        }
        uutInput.classList.toggle('tol-fail', outOfTolerance);
        tr.classList.toggle('row-tol-fail', outOfTolerance);
        tr.classList.toggle('row-tol-pass', correctionRdgTd.classList.contains('tol-pass'));
      }

      function handleRowInput() {
        recompute();
        onChange();
      }

      // Rewrites the UUT Rdg as something the UUT could actually show:
      // the nearest multiple of its scale resolution — under an SR of
      // 0.02, "57.03" becomes "57.04" and "59" becomes "59.00". Nothing
      // happens while SR is blank or isn't a number.
      function applyResolution() {
        const resolution = parseResolution(uutResolutionInput.value);
        if (!resolution) return;
        const formatted = snapReadings(uutInput.value, resolution);
        if (formatted === uutInput.value) return;
        uutInput.value = formatted;
        recompute();
      }

      labRdgInput.addEventListener('input', handleRowInput);
      uutInput.addEventListener('input', handleRowInput);
      // Once the reading has been keyed in and the box left — not while
      // typing, which would fight the cursor.
      uutInput.addEventListener('change', () => {
        applyResolution();
        onChange();
      });
      tr._applyResolution = applyResolution;
      removeBtn.addEventListener('click', () => {
        const rowPhotos = tr._photos.slice();
        tr.remove();
        onChange();
        deleteUnusedPhotos(rowPhotos);
      });

      tr._recompute = recompute;
      recompute();
    }

    addRowBtn.addEventListener('click', () => {
      if (tplRows) tplRows.addRow(null);
      else addRow();
      onChange();
    });

    function collectRowsData() {
      if (tplRows) return tplRows.collect();
      return Array.from(interpTbody.children).map((tr) => ({
        labRdg: tr.children[0].querySelector('input').value,
        uutRdg: tr.children[3].querySelector('input').value,
        photos: tr._photos.slice(),
      }));
    }

    function tableVerdicts() {
      const rows = Array.from(interpTbody.children);
      const failed = rows.filter((tr) => tr.classList.contains('row-tol-fail')).length;
      return { judged: failed + rows.filter((tr) => tr.classList.contains('row-tol-pass')).length, failed };
    }

    function syncFold() {
      section.classList.toggle('section-collapsed', folded);
      foldBtn.setAttribute('aria-expanded', String(!folded));
      if (!folded) {
        foldSummary.textContent = '';
        return;
      }
      const readings = collectRowsData().filter((row) => !isBlankRow(row)).length;
      const { failed } = tableVerdicts();
      const scope = tableSelect.value !== '' ? tableSelect.options[tableSelect.selectedIndex].textContent : '';
      // Which certificate, only where the equipment has more than one.
      const cert = selectedCert && certOptions.length > 1 ? selectedCert : '';
      foldSummary.textContent = [cert, scope, `${readings} reading${readings === 1 ? '' : 's'}`, failed > 0 ? `${failed} out of tolerance` : ''].filter(Boolean).join(' · ');
    }
    foldBtn.addEventListener('click', () => {
      folded = !folded;
      onChange();
    });

    const api = {
      el: section,
      useCertificate,
      // For an uncertainty budget: which template table this is, its rows
      // worked out, and its certificate's expanded uncertainty at a
      // reading (undefined while no certificate is chosen).
      itemId: tplItem ? tplItem.id : null,
      budgetRows() {
        return tplRows ? tplRows.evaluated() : [];
      },
      uncertaintyReader() {
        if (rawPoints.length === 0 && rawUPoints.length === 0) return undefined;
        return (x) => CalcCore.uncertaintyAt(currentUPoints, x);
      },
      // The equipment's list of certificates may have changed (a scan
      // just made); which one this table is on has not.
      refreshCertificates() {
        populateCertSelect();
        refresh(true);
      },
      getCertificate() {
        return selectedCert;
      },
      // Nothing entered yet: no reading, no photo.
      isBlank() {
        return collectRowsData().every(isBlankRow);
      },
      recompute: recomputeRows,
      getVerdicts: tableVerdicts,
      refreshSummary: syncFold,
      applyResolution() {
        Array.from(interpTbody.children).forEach((tr) => tr._applyResolution && tr._applyResolution());
      },
      // "Table N" — and no remove button on a worksheet's only table. A
      // template's table is called what the template calls it, and is
      // part of the form: it can't be removed.
      setNumber(number, total) {
        title = tplItem ? tplItem.title || 'Calibration table' : `Table ${number}`;
        titleEl.textContent = title;
        removeTableBtn.classList.toggle('hidden', Boolean(tplItem) || total < 2);
      },
      // The template says this table must be filled in, and it isn't.
      missingRequired() {
        return Boolean(tplItem && tplItem.required && tplRows && tplRows.isMissingRequired());
      },
      getTitle() {
        return title;
      },
      getState() {
        return {
          cert: selectedCert,
          tableIndex: tableSelect.value !== '' ? Number(tableSelect.value) : 0,
          uutUnit: uutUnitSelect.value || null,
          stage,
          tolType: tolTypeSelect.value,
          tolPct: tolPctInput.value,
          tolFs: tolFsInput.value,
          tolAdd: tolAddInput.value,
          collapsed: folded,
          rows: collectRowsData(),
          ...(tplItem ? { itemId: tplItem.id, tol: tplRows.getTol() } : {}),
        };
      },
      // This table as a saved record keeps it: the computed columns as
      // currently displayed, and what it was read against in words
      // rather than as an index into a certificate that may change.
      // Blank rows (no Lab Rdg, no UUT Rdg and no photo) are dropped — a
      // placeholder row isn't data worth keeping.
      getRecord() {
        const scopeOption = tableSelect.value !== '' ? tableSelect.options[tableSelect.selectedIndex] : null;
        // A template's table is kept whole — headings and every cell —
        // in `form`, beside rows that say of each what a row of the
        // simple table says.
        const snapshot = tplRows ? tplRows.record() : null;
        const rows = snapshot ? snapshot.rows : Array.from(interpTbody.children)
          .map((tr) => ({
            labRdg: tr.children[0].querySelector('input').value,
            labCorrectionRdg: tr.children[1].textContent,
            actLabRdg: tr.children[2].textContent,
            uutRdg: tr.children[3].querySelector('input').value,
            correctionRdg: tr.children[4].textContent,
            photos: tr._photos.slice(),
            outOfTolerance: tr.classList.contains('row-tol-fail'),
          }))
          .filter((r) => r.labRdg.trim() !== '' || r.uutRdg.trim() !== '' || r.photos.length > 0);
        const entry = certEntry();
        return {
          // The certificate it was read against, and the two things
          // about it a record shows, as they stood when this was saved.
          cert: selectedCert,
          certDue: entry ? entry.due || null : null,
          certTrace: entry ? entry.trace || null : null,
          // Which of that certificate's tables it was, for a record opened
          // again as a worksheet; the label is for everything else.
          tableIndex: tableSelect.value !== '' ? Number(tableSelect.value) : null,
          scopeUnitLabel: scopeOption ? scopeOption.textContent : null,
          uutUnit: uutUnitSelect.value || null,
          stage,
          tolType: tolTypeSelect.value,
          tolPct: tolPctInput.value || null,
          tolFs: tolFsInput.value || null,
          tolAdd: tolAddInput.value || null,
          labRdgHeader: labRdgHeader.textContent,
          uutRdgHeader: uutRdgHeader.textContent,
          rows,
          ...(snapshot ? { form: snapshot.form, title: title || null, itemId: tplItem.id, tol: tplRows.getTol() } : {}),
        };
      },
    };

    removeTableBtn.addEventListener('click', () => removeTable(api));

    // --- Restore this table's saved state (or start blank) ---
    // Against whatever equipment the worksheet is on at this moment.
    // A new table's accuracy starts as "± fixed", the commonest kind.
    // The kind is only what was saved if figures were saved with it: a
    // table whose accuracy was never filled in shows the default,
    // whatever kind it happened to be left on.
    const accuracyEntered = tableState && (tableState.tolPct || tableState.tolFs || tableState.tolAdd);
    tolTypeSelect.value = (accuracyEntered && tableState.tolType) || 'fixed';
    if (tolTypeSelect.value === '') tolTypeSelect.value = 'fixed';
    tolPctInput.value = (tableState && tableState.tolPct) || '';
    tolFsInput.value = (tableState && tableState.tolFs) || '';
    tolAddInput.value = (tableState && tableState.tolAdd) || '';
    updateToleranceVisibility();
    stageRow.classList.toggle('hidden', Boolean(tplItem));
    // A reading is added where the last one ends: the button goes under
    // the table, after the last row.
    const addRowFooter = el('div', 'reading-table-footer');
    addRowFooter.appendChild(addRowBtn);
    section.appendChild(addRowFooter);
    if (tplItem) {
      // The template's tolerance columns judge its readings, not an
      // accuracy setting; the certificate pickers are only there for a
      // table that reads the reference's certificate; and rows can be
      // added only where the template allows it.
      accuracyGrid.classList.add('hidden');
      // (or its uncertainty, for an uncertainty budget)
      const readsCertificate = WorksheetTemplates.usesReference(template ? template.form : null, tplItem);
      certGrid.classList.toggle('hidden', !readsCertificate);
      setupEl.classList.toggle('hidden', !readsCertificate);
      addRowFooter.classList.toggle('hidden', tplItem.table.allowAddRows === false);
      section.classList.add('tpl-reading-table');
      if (tplItem.description) {
        const note = el('p', 'tpl-q-desc', tplItem.description);
        section.querySelector('.result-header').after(note);
      }
      tplRows = WorksheetTemplates.createTemplateRows({
        item: tplItem,
        table: section.querySelector('table'),
        env: {
          cf: (reading) => interpolateCorrection(reading),
          onChange: () => onChange(),
        },
        tol: tableState && tableState.tol,
      });
    }
    syncStage();
    // Its certificate: the one it was saved with; for a table from before
    // tables chose their own, the one the worksheet had; for a table
    // that is new, the newest the equipment has that is still good.
    if (tableState && tableState.cert !== undefined) selectedCert = tableState.cert;
    else selectedCert = inheritedCert !== null ? inheritedCert : defaultCertificate();
    populateCertSelect();
    refresh(false);
    if (tableState && tableState.tableIndex != null && !tableSelect.disabled && tableSelect.options[tableState.tableIndex]) {
      tableSelect.value = String(tableState.tableIndex);
      refresh(true);
    }
    if (tableState && tableState.uutUnit && !uutUnitSelect.disabled) {
      uutUnitSelect.value = tableState.uutUnit;
      applyUnitConversion();
    }
    const savedRows = !madeOver && tableState && Array.isArray(tableState.rows) && tableState.rows.length > 0 ? tableState.rows : null;
    if (savedRows) savedRows.forEach((r) => (tplRows ? tplRows.addRow(r) : addRow(r.labRdg, r.uutRdg, r.photos)));
    if (tplRows) {
      // At least the template's own rows (its test points are by row).
      for (let i = tplRows.collect().length; i < tplItem.table.rows; i += 1) tplRows.addRow(null);
    } else if (!savedRows) {
      for (let i = 0; i < DEFAULT_ROW_COUNT; i += 1) addRow();
    }

    return api;
  }

  // --- Tables side by side ---
  // A worksheet's tables are in a row, each the width of the page, and
  // are swiped between: left for the next, right for the one before,
  // snapping into place (style.css does that). The bar over them says
  // which is showing, with a dot per table and arrows for where there
  // is nothing to swipe with — a mouse.

  // The table that is showing: the one whose left edge is nearest the
  // row's own.
  function showingIndex() {
    if (tables.length === 0) return 0;
    const edge = tablesEl.getBoundingClientRect().left;
    let nearest = 0;
    tables.forEach((table, index) => {
      if (Math.abs(table.el.getBoundingClientRect().left - edge) < Math.abs(tables[nearest].el.getBoundingClientRect().left - edge)) nearest = index;
    });
    return nearest;
  }
  function showTable(index) {
    const table = tables[Math.max(0, Math.min(tables.length - 1, index))];
    if (!table) return;
    tablesEl.scrollTo({ left: table.el.getBoundingClientRect().left - tablesEl.getBoundingClientRect().left + tablesEl.scrollLeft, behavior: 'smooth' });
  }

  function syncPager() {
    // A template's worksheet is its form, top to bottom: questions and
    // tables in the form's order, not tables side by side.
    if (template) {
      pagerEl.classList.add('hidden');
      tablesEl.style.height = '';
      return;
    }
    pagerEl.classList.toggle('hidden', tables.length < 2);
    // The row is as tall as the table that is showing, not as the
    // tallest of them, so what follows sits right under it.
    tablesEl.style.height = tables.length > 0 ? `${tables[showingIndex()].el.offsetHeight}px` : '';
    if (tables.length === 0) return;
    const showing = showingIndex();
    const mark = ADJUST_STAGES[tables[showing] && tables[showing].el.dataset.stage];
    pagerLabel.textContent = `Table ${showing + 1} of ${tables.length}${mark ? ` · ${mark}` : ''}`;
    pagerPrev.disabled = showing === 0;
    pagerNext.disabled = showing === tables.length - 1;
    if (pagerDots.children.length !== tables.length) {
      pagerDots.innerHTML = '';
      tables.forEach((table, index) => {
        const dot = el('button', 'table-pager-dot');
        dot.type = 'button';
        dot.setAttribute('aria-label', `Table ${index + 1}`);
        dot.addEventListener('click', () => showTable(index));
        pagerDots.appendChild(dot);
      });
    }
    Array.from(pagerDots.children).forEach((dot, index) => dot.classList.toggle('active', index === showing));
  }

  pagerPrev.addEventListener('click', () => showTable(showingIndex() - 1));
  pagerNext.addEventListener('click', () => showTable(showingIndex() + 1));
  // Swiping is the row scrolling; the bar follows it once a frame.
  let pagerFrame = null;
  tablesEl.addEventListener('scroll', () => {
    if (pagerFrame !== null) return;
    pagerFrame = requestAnimationFrame(() => {
      pagerFrame = null;
      syncPager();
    });
  });
  // A table grows and shrinks (a reading added, a photo loaded, a fold),
  // and the screen can be turned: the row's height follows.
  const pagerSizes = window.ResizeObserver ? new ResizeObserver(() => syncPager()) : null;
  if (pagerSizes) pagerSizes.observe(tablesEl);

  function renumberTables() {
    tables.forEach((table, index) => table.setNumber(index + 1, tables.length));
  }

  function addTable(tableState, tplItem) {
    const table = createReadingTable(tableState, tplItem || null);
    tables.push(table);
    tablesEl.appendChild(table.el);
    if (pagerSizes) pagerSizes.observe(table.el);
    renumberTables();
    return table;
  }

  // Lays out what's between UUT info and End of job: for a template,
  // its form — a card for each section and question, a reading table
  // for each calibration table — and for an unofficial record, its
  // tables. `tableStates` are the tables as getState() gave them (a
  // template's by the id of its table in the form).
  function buildWorksheetBody(tableStates) {
    tables.splice(0).forEach((table) => table.el.remove());
    questionViews.splice(0);
    tablesEl.innerHTML = '';
    root.querySelectorAll('.tpl-panel-fields').forEach((box) => box.remove());
    tablesEl.classList.toggle('reading-tables-stacked', Boolean(template));
    addTableBtn.classList.toggle('hidden', Boolean(template));
    tablesFooter.classList.toggle('hidden', Boolean(template));
    const states = (Array.isArray(tableStates) ? tableStates : []).filter(Boolean);
    if (!template) {
      if (states.length > 0) states.forEach((state) => addTable(state));
      else addTable(null);
      return;
    }
    const byItem = new Map(states.filter((s) => s.itemId).map((s) => [s.itemId, s]));
    // Tables from before it was this template (a simple table, another
    // template's) go into its tables in order: their certificate and
    // the readings that fit come too.
    const loose = states.filter((s) => !s.itemId || !template.form.items.some((it) => it.id === s.itemId));
    // A section named like one of the worksheet's own (UUT info) adds its
    // questions to that section, as more fields at the end of it.
    const placed = WorksheetTemplates.placeInAppSections(template.form.items);
    const fieldBoxes = {};
    const fieldBoxFor = (key) => {
      if (!fieldBoxes[key]) {
        const section = root.querySelector(`[data-section="${key}"]`);
        if (!section) return null;
        fieldBoxes[key] = section.appendChild(el('div', 'tpl-panel-fields'));
      }
      return fieldBoxes[key];
    };
    template.form.items.forEach((item) => {
      if (item.type === 'section') {
        if (!placed.merged.includes(item.id)) tablesEl.appendChild(WorksheetTemplates.createSectionCard(item));
      } else if (item.type === 'calibration' && item.table && Array.isArray(item.table.columns)) {
        addTable(byItem.get(item.id) || loose.shift() || null, item);
      } else if (WorksheetTemplates.QUESTION_TYPES.includes(item.type)) {
        const appSection = placed.fields[item.id] || null;
        const box = appSection && fieldBoxFor(appSection);
        const view = WorksheetTemplates.createQuestion(item, templateAnswers[item.id], () => {
          templateAnswers[item.id] = view.getValue();
          onChange();
        }, box ? { field: true } : undefined);
        view.appSection = box ? appSection : null;
        questionViews.push(view);
        (box || tablesEl).appendChild(view.el);
      } else if (item.type === 'budget') {
        // Worked out from its table's rows, whichever order they're in.
        const tableItem = WorksheetTemplates.budgetTableOf(template.form, item);
        const view = WorksheetTemplates.createBudget(item, templateAnswers[item.id], () => {
          templateAnswers[item.id] = view.getValue();
          onChange();
        }, {
          getTable() {
            const table = tableItem && tables.find((tb) => tb.itemId === tableItem.id);
            return table ? { item: tableItem, rows: table.budgetRows(), uf: table.uncertaintyReader() } : null;
          },
          // The UUT's resolution, typed once in UUT info.
          getUutResolution: () => uutResolutionInput.value,
        });
        questionViews.push(view);
        tablesEl.appendChild(view.el);
      }
    });
    scheduleBudgets();
  }

  function removeTable(table) {
    if (tables.length < 2) return;
    if (!window.confirm(`Remove ${table.getTitle()} and its readings?`)) return;
    const photoIds = rowPhotoIds(table.getState().rows);
    tables.splice(tables.indexOf(table), 1);
    table.el.remove();
    renumberTables();
    onChange();
    // After the change is saved, so photos only this table held are
    // seen as let go of.
    deleteUnusedPhotos(photoIds);
  }

  // --- Type of worksheet ---
  // The picker is there when Settings has the page set to "Worksheet",
  // and lists the worksheet templates only: Settings is the one switch
  // between those and an unofficial record. A worksheet that is still
  // a simple table then (it had readings when Settings was changed, or
  // there was no template yet) is shown as having none chosen yet.
  // Changing the type lays the worksheet out again as the new template:
  // its tables keep their certificate, their photos and the readings
  // the new one has a column for; answers to questions it doesn't have
  // are dropped.
  function populateTypeSelect() {
    const templates = loadWorksheetTemplates();
    typeSelect.innerHTML = '';
    if (worksheetType === '') typeSelect.appendChild(el('option', null, templates.length > 0 ? '— Choose a type —' : '— No worksheet templates yet —')).value = '';
    templates.forEach((t) => {
      typeSelect.appendChild(el('option', null, t.name || t.form.title || 'Untitled template')).value = t.id;
    });
    // Its template was removed from the list since it was begun: it is
    // finished on the copy it kept.
    if (template && !templates.some((t) => t.id === template.id)) {
      typeSelect.appendChild(el('option', null, `${template.name || 'Template'} (removed)`)).value = template.id;
    }
    typeSelect.value = worksheetType;
    typeSelect.disabled = templates.length === 0 && !template;
    typeNote.textContent = templates.length === 0
      ? (canManageWorksheetTemplates()
        ? 'No worksheet templates yet. Add one in Settings → Worksheet templates.'
        : 'No worksheet templates yet. An admin adds them in Settings, signed in to the shared server.')
      : '';
    typeNote.classList.toggle('hidden', templates.length > 0);
  }
  populateTypeSelect();
  typeRow.classList.toggle('hidden', !worksheetMode);
  // The list may have just arrived from the server: the picker is
  // brought up to date before it opens.
  typeSelect.addEventListener('mousedown', () => { if (!typeSelect.disabled) populateTypeSelect(); });
  typeSelect.addEventListener('focus', () => populateTypeSelect());
  typeSelect.addEventListener('change', () => {
    // Answers filled in from the customer's equipment aren't lost: the new
    // type's questions are filled in from it too.
    const keyedIn = questionViews.some((view) => isAnswered(view) && !antItem.isUntouched(`q:${view.item.id}`));
    const hasReadings = tables.some((table) => !table.isBlank()) || keyedIn;
    if (hasReadings && !window.confirm('Change the type of this worksheet?\n\nIt is laid out again as the new type. Readings that have no column in it, and answers to questions it doesn\'t have, are dropped.')) {
      typeSelect.value = worksheetType;
      return;
    }
    const states = tables.map((table) => table.getState());
    worksheetType = typeSelect.value;
    template = templateFor(worksheetType);
    const itemIds = new Set(template ? template.form.items.map((it) => it.id) : []);
    templateAnswers = Object.fromEntries(Object.entries(templateAnswers).filter(([itemId]) => itemIds.has(itemId)));
    try {
      if (worksheetType) localStorage.setItem(LAST_WORKSHEET_TYPE_KEY, worksheetType);
    } catch {
      // Not remembered for the next new worksheet; nothing else is lost.
    }
    buildWorksheetBody(states);
    populateTypeSelect();
    antItem.refill();
    onChange();
  });

  // A new table starts as a copy of the last one's setup — its
  // certificate, scope/unit table, UUT unit and accuracy — since the
  // usual reason for a second table is the same readings again after
  // adjusting, and all of it can be changed for a table that's another
  // scope or another certificate. Like any new table, it starts as
  // "before adjust".
  addTableBtn.addEventListener('click', () => {
    const last = tables[tables.length - 1].getState();
    const table = addTable({
      cert: last.cert,
      tableIndex: last.tableIndex,
      uutUnit: last.uutUnit,
      tolType: last.tolType,
      tolPct: last.tolPct,
      tolFs: last.tolFs,
      tolAdd: last.tolAdd,
    });
    onChange();
    table.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  function getState() {
    return {
      equipmentId: selectedEquipmentId,
      uutModel: uutModelInput.value,
      uutSerial: uutSerialInput.value,
      uutTag: uutTagInput.value,
      uutMaker: uutMakerInput.value,
      uutRange: uutRangeInput.value,
      uutResolution: uutResolutionInput.value,
      remarks: remarksInput.value,
      calDate: calDateInput.value,
      technician: technicianInput.value,
      ambientTemp: ambientTempInput.value,
      ambientHumidity: ambientHumidityInput.value,
      ambientPressure: ambientPressureInput.value,
      endTemp: endTempInput.value,
      endHumidity: endHumidityInput.value,
      endPressure: endPressureInput.value,
      savedAtLeastOnce: hasSavedRecord,
      othersEdit,
      recordId,
      worksheetType,
      templateAnswers: template ? currentTemplateAnswers() : {},
      template: template ? WorksheetTemplates.withoutMedia(template) : null,
      collapsed: Array.from(foldedSections),
      antItem: antItem ? antItem.getState() : (initialState && initialState.antItem) || null,
      tables: tables.map((table) => table.getState()),
    };
  }

  // A template's answers in words, in the form's order — for the Records
  // page and the printed sheet, which show them without the template.
  function templateAnswerList() {
    if (!template) return null;
    return questionViews
      .map((view) => ({
        id: view.item.id,
        title: view.item.title || 'Untitled question',
        text: WorksheetTemplates.answerText(view.item, view.getValue()),
        // shown in that section of the record (e.g. 'uut': UUT Info) rather than with the template's other answers
        ...(view.appSection ? { section: view.appSection } : {}),
      }))
      .filter((answer) => answer.text.trim() !== '');
  }

  // What a template needs filled in that isn't yet: its required
  // questions and tables. Each question says so under itself.
  function missingRequired() {
    if (!template) return [];
    const missing = [];
    questionViews.forEach((view) => {
      const empty = view.item.required && view.isEmpty();
      view.showError(empty ? (view.requiredMessage ? view.requiredMessage() : 'This is a required question') : '');
      if (empty) missing.push({ title: view.item.title || 'a question', el: view.el });
    });
    tables.forEach((table) => {
      if (table.missingRequired()) missing.push({ title: table.getTitle(), el: table.el });
    });
    return missing;
  }

  // --- Save (writes to the UUT database — see database.html) ---
  // A snapshot, not a live reference: each table is captured as it reads
  // right now (see getRecord above) rather than re-derived later, so the
  // record stays meaningful even if this equipment's certificate changes
  // on a future scan. A table with no readings in it is left out.
  function buildSavedRecord() {
    const allTables = tables.map((table) => table.getRecord());
    const savedTables = allTables.filter((table) => table.rows.length > 0);

    // The certificates the record rests on: those its tables were read
    // against, each once, in table order (with no readings anywhere,
    // those of every table). Each table keeps its own; the record as a
    // whole names them all, for the Records page's list, search and
    // Reference Info — one certificate as it always has, several as
    // "A, B", with the certificate each due date or traceability
    // belongs to given beside it where they differ.
    const used = [];
    (savedTables.length > 0 ? savedTables : allTables).forEach((table) => {
      if (table.cert !== null && !used.some((u) => u.cert === table.cert)) used.push({ cert: table.cert, due: table.certDue, trace: table.certTrace });
    });
    const perCertificate = (key) => {
      const values = used.filter((u) => u[key]);
      if (values.length === 0) return null;
      if (used.length === 1 || (values.length === used.length && values.every((u) => u[key] === values[0][key]))) return values[0][key];
      return values.map((u) => `${u[key]} (${u.cert || 'no certificate no.'})`).join(', ');
    };

    return {
      savedAt: new Date().toISOString(),
      uutModel: uutModelInput.value || null,
      uutSerial: uutSerialInput.value || null,
      uutTag: uutTagInput.value || null,
      uutMaker: uutMakerInput.value || null,
      uutRange: uutRangeInput.value || null,
      uutResolution: uutResolutionInput.value || null,
      // The customer's equipment its sticker was scanned for (ant-item.js):
      // what's known of it that has no box on the worksheet, in words, and
      // the link itself, to open the record again as a worksheet.
      uutDetails: antItem.recordDetails(),
      antItem: antItem.getState(),
      remarks: remarksInput.value.trim() || null,
      calDate: calDateInput.value || null,
      technician: technicianInput.value.trim() || null,
      ambientTemp: ambientTempInput.value || null,
      ambientHumidity: ambientHumidityInput.value || null,
      ambientPressure: ambientPressureInput.value || null,
      endTemp: endTempInput.value || null,
      endHumidity: endHumidityInput.value || null,
      endPressure: endPressureInput.value || null,
      result: worksheetVerdict().result,
      worksheetType: worksheetType || null,
      // Made from a template: its name, the answers to its questions in
      // words (what the record shows) and as they were given (to open
      // the record again as a worksheet).
      templateName: template ? template.name || template.form.title || null : null,
      answers: templateAnswerList(),
      templateAnswers: template ? currentTemplateAnswers() : null,
      equipmentId: selectedEquipmentId,
      equipmentCert: used.map((u) => u.cert).filter(Boolean).join(', ') || null,
      equipmentName: equipmentName() || null,
      equipmentDue: perCertificate('due'),
      equipmentTrace: perCertificate('trace'),
      tables: savedTables,
    };
  }
  function showSaveStatus(message, isError) {
    saveStatus.textContent = message;
    saveStatus.classList.remove('hidden');
    saveStatus.classList.toggle('save-status-error', Boolean(isError));
  }

  // The first Save adds a record to the Records page, under this
  // worksheet's customer folder. Every Save after that writes over that
  // same record — a correction doesn't leave the uncorrected one
  // beside it — unless "Save as a new record" is used, which adds a
  // separate one and makes that the one this worksheet goes on to
  // update. A record that's been deleted on the Records page in the
  // meantime is simply saved afresh.
  async function saveRecord(asNew) {
    if (!uutModelInput.value.trim() && !uutSerialInput.value.trim()) {
      showSaveStatus('Enter a UUT Model and/or Serial No. before saving.', true);
      return;
    }
    const missing = missingRequired();
    if (missing.length > 0) {
      const names = missing.slice(0, 3).map((m) => `“${m.title}”`).join(', ');
      showSaveStatus(`Fill in ${names}${missing.length > 3 ? ` and ${missing.length - 3} more` : ''} before saving.`, true);
      missing[0].el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    let existing = asNew ? null : linkedRecord();
    // Saving over someone else's record: their own password first, if it
    // wasn't given when the record was opened for editing.
    if (existing && isOthersRecord(existing) && !othersEdit) {
      const edit = await confirmOthersRecord(existing, 'edit');
      if (!edit) {
        showSaveStatus('Not saved: this record is someone else\'s, and saving over it needs your password. Use “Save as a new record” to keep your own copy instead.', true);
        return;
      }
      othersEdit = edit;
      existing = linkedRecord();
      if (!existing) return;
    }
    // A record that's been moved to another customer folder on the
    // Records page stays where it was put.
    const filedUnder = existing
      ? { customerId: existing.customerId || null, customerName: existing.customerName || null }
      : tabCustomerFields(id);
    // Who saved it first stays its owner; a change by anyone else is
    // added to its edits, once for each time it was opened to edit.
    const earlierEdits = existing && Array.isArray(existing.edits) ? existing.edits : [];
    const ownership = existing
      ? {
        savedBy: existing.savedBy || (existing.technician ? { id: null, name: existing.technician } : currentSaver()),
        edits: othersEdit && !othersEdit.logged && isOthersRecord(existing) ? [...earlierEdits, { ...othersEdit }] : earlierEdits,
      }
      : { savedBy: currentSaver(), edits: [] };
    if (othersEdit && existing) othersEdit = { ...othersEdit, logged: true };
    const record = { ...buildSavedRecord(), ...filedUnder, ...ownership };
    if (!record.savedBy) delete record.savedBy;
    if (record.edits.length === 0) delete record.edits;
    const label = formatUutLabel(record.uutModel, record.uutSerial);
    if (existing) {
      record.id = existing.id;
      const photosBefore = worksheetPhotoIds(existing);
      replaceUutRecord(existing.id, record);
      hasSavedRecord = true;
      onChange();
      // After the save: a photo the record had and no longer has, and
      // that nothing else uses, goes.
      deleteUnusedPhotos(photosBefore);
      showSaveStatus(`✓ Updated "${label}" on the Records page.`, false);
      return;
    }
    record.id = makeRecordId();
    recordId = record.id;
    // A new record of this worksheet is this person's own, whatever it was opened from.
    othersEdit = null;
    addUutRecord(record);
    hasSavedRecord = true;
    onChange(); // persists the link to the record and refreshes this tab's chip label
    showSaveStatus(`✓ Saved as "${label}" — view it on the Records page.`, false);
  }

  saveBtn.addEventListener('click', () => saveRecord(false));
  saveNewBtn.addEventListener('click', () => saveRecord(true));
  // Takes a label just scanned into this tab — called by the shared
  // scanner above when this is the active tab. `scan` is what was read
  // from it. If it is other equipment than the worksheet was on, every
  // table is read against it from now: its first certificate that is
  // still good, and that certificate's first scope. If it is the same
  // equipment again (a new label, after a certificate was renewed),
  // only tables with nothing in them yet do that: a table that has
  // readings stays with the certificate they were worked out against,
  // and simply has the label's certificates added to its list.
  function selectEquipment(scan) {
    const sameEquipment = selectedEquipmentId === scan.id;
    selectedEquipmentId = scan.id;
    populateEquipmentSelect();
    renderEquipmentInfo();
    const scanned = scanCertificates(scan);
    const start = scanned.find((certificate) => !isCalibrationDue(certificate.due)) || scanned[0];
    tables.forEach((table) => {
      if (!sameEquipment || table.isBlank()) table.useCertificate(start ? start.cert : null);
      else table.refreshCertificates();
    });
    onChange();
  }
  // --- Restore this worksheet's saved state (or start blank) ---
  // Equipment is looked up by its ID against the live history rather
  // than trusting a stored dropdown index, since scans since the last
  // save could have shifted indices around.
  if (initialState && initialState.equipmentId != null) selectedEquipmentId = initialState.equipmentId;
  if (initialState) {
    uutModelInput.value = initialState.uutModel || '';
    uutSerialInput.value = initialState.uutSerial || '';
    uutTagInput.value = initialState.uutTag || '';
    uutMakerInput.value = initialState.uutMaker || '';
    uutRangeInput.value = initialState.uutRange || '';
    uutResolutionInput.value = initialState.uutResolution || '';
    remarksInput.value = initialState.remarks || '';
    ambientTempInput.value = initialState.ambientTemp || '';
    ambientHumidityInput.value = initialState.ambientHumidity || '';
    ambientPressureInput.value = initialState.ambientPressure || '';
    endTempInput.value = initialState.endTemp || '';
    endHumidityInput.value = initialState.endHumidity || '';
    endPressureInput.value = initialState.endPressure || '';
    hasSavedRecord = Boolean(initialState.savedAtLeastOnce);
  }
  // A worksheet that has never had a date starts with today's; one
  // that has keeps what it had, blank included. The technician is the
  // one named in Settings until the worksheet says otherwise — which
  // covers a worksheet begun before that name was filled in — but a
  // record opened for editing keeps its own, blank or not.
  calDateInput.value = initialState && 'calDate' in initialState ? initialState.calDate || '' : todayDateValue();
  technicianInput.value = (initialState && initialState.technician) || (recordId ? '' : loadSettings().technician);
  populateEquipmentSelect();
  renderEquipmentInfo();

  // Each table restores itself against the equipment just selected. A
  // worksheet from before there could be more than one table kept its
  // rows, scope/unit table and UUT unit on the worksheet itself —
  // worksheetTables (history.js) reads that as the tables it'd be now,
  // and gives a table with no accuracy of its own the one the worksheet
  // had when accuracy was still set once for all of them.
  buildWorksheetBody(worksheetTables(initialState));

  // --- The customer's equipment ---
  // The boxes its details go in: these five, and the template's questions
  // that ask for the same things.
  const uutSection = root.querySelector('[data-section="uut"]');
  const uutBoxes = [['model', uutModelInput], ['serial_no', uutSerialInput], ['tag_no', uutTagInput], ['make', uutMakerInput], ['range', uutRangeInput]]
    .map(([detail, input]) => ({ name: `uut:${detail}`, detail, get: () => input.value, set: (value) => { input.value = value; } }));
  antItem = AntItem.createStrip({
    el: q('ant-strip'),
    getBoxes: () => [...uutBoxes, ...(template ? AntItem.questionBoxes(template.form.items, questionViews) : [])],
    fill(changes) {
      filling = true;
      changes.forEach(({ box, value }) => box.set(value));
      filling = false;
      onChange();
    },
    onChange,
    isSaved: () => Boolean(linkedRecord()),
    scan: scanFromWorksheet,
    onDifferences: askWhenItSuits,
  }, initialState && initialState.antItem);
  // Laid out as another type than it was kept as: its questions are new.
  // Once the page is ready, as it's a change like any other.
  if (madeOver) setTimeout(() => antItem.refill(), 0);
  refreshSummaries();

  return {
    getState,
    selectEquipment,
    antItem,
    // A customer's equipment sticker, scanned for this worksheet. What comes
    // of it is in UUT info, so that's opened and brought into view.
    takeSticker(sticker) {
      foldedSections.delete('uut');
      antItem.scan(sticker);
      afterCameraCloses(() => uutSection.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    },
    // Nothing on it but what a new one starts with.
    isBlank: () => !recordId && !antItem.getUrl()
      && [...uutBoxes.map((box) => box.get()), uutResolutionInput.value, remarksInput.value].every((value) => value.trim() === '')
      && tables.every((table) => table.isBlank())
      && !questionViews.some(isAnswered),
    getRecordId: () => recordId,
    // Someone else's record, opened again to edit with their password given.
    setOthersEdit(edit) {
      othersEdit = edit;
      onChange();
    },
  };
}

// --- A saved record, opened as a worksheet ---
// The Records page's Edit button (history.js's "Edit this record"
// handoff). A record is the worksheet as it read when saved, so it
// turns back into one: its details, and each table's inputs — the
// computed figures are worked out again from the reference data.
function recordToTabState(record) {
  // A table of a record from before tables kept their own certificate
  // was read against the record's one.
  const tableCert = (table) => (table.cert !== undefined ? table.cert : record.equipmentCert != null ? record.equipmentCert : null);
  const scopeLabels = (cert) => {
    const entry = heldCertificates(record.equipmentId).find((certificate) => certificate.cert === cert);
    return entry && Array.isArray(entry.tables) ? entry.tables.map((table, index) => [table.scope, table.unit].filter(Boolean).join(' · ') || `Table ${index + 1}`) : [];
  };
  return {
    recordId: record.id,
    savedAtLeastOnce: true,
    worksheetType: record.worksheetType || '',
    templateAnswers: record.templateAnswers && typeof record.templateAnswers === 'object' ? record.templateAnswers : {},
    equipmentId: record.equipmentId,
    uutModel: record.uutModel || '',
    uutSerial: record.uutSerial || '',
    uutTag: record.uutTag || '',
    uutMaker: record.uutMaker || '',
    uutRange: record.uutRange || '',
    uutResolution: record.uutResolution || '',
    antItem: record.antItem || null,
    remarks: record.remarks || '',
    calDate: record.calDate || '',
    technician: record.technician || '',
    ambientTemp: record.ambientTemp || '',
    ambientHumidity: record.ambientHumidity || '',
    ambientPressure: record.ambientPressure || '',
    endTemp: record.endTemp || '',
    endHumidity: record.endHumidity || '',
    endPressure: record.endPressure || '',
    tables: worksheetTables(record).map((table) => ({
      cert: tableCert(table),
      // A record from before it kept the table's number is matched by
      // what the table was called.
      tableIndex: Number.isInteger(table.tableIndex) ? table.tableIndex : Math.max(0, scopeLabels(tableCert(table)).indexOf(table.scopeUnitLabel)),
      uutUnit: table.uutUnit || null,
      stage: ADJUST_STAGES[table.stage] ? table.stage : '',
      tolType: table.tolType,
      tolPct: table.tolPct,
      tolFs: table.tolFs,
      tolAdd: table.tolAdd,
      ...(table.itemId ? { itemId: table.itemId, tol: table.tol || {} } : {}),
      rows: (Array.isArray(table.rows) ? table.rows : []).map((row) => ({ labRdg: row.labRdg || '', uutRdg: row.uutRdg || '', photos: rowPhotoIds([row]), ...(row.v ? { v: row.v } : {}) })),
    })),
  };
}
// Goes to the worksheet a record is already open in, or opens it in a
// new one, in the record's customer folder.
function openRecordAsWorksheet(record) {
  const open = tabInstances.find((tab) => tab.api.getRecordId() === record.id);
  // The Records page asked for the password, for someone else's record.
  const othersEdit = takePendingEditConfirmation(record.id);
  if (open) {
    if (othersEdit) open.api.setOthersEdit(othersEdit);
    setActiveCustomer(open.customerId);
    setActiveTab(open.id);
    return;
  }
  activeCustomerId = loadCustomers().some((c) => c.id === record.customerId) ? record.customerId : null;
  renderCustomerSelect();
  const state = recordToTabState(record);
  if (othersEdit) state.othersEdit = othersEdit;
  addTab(state);
  // Every certificate its tables were read against has to be among the
  // scans still, for the corrections to be worked out again.
  const missing = [];
  state.tables.forEach((table) => {
    const held = heldCertificates(record.equipmentId).some((certificate) => certificate.cert === table.cert);
    const name = table.cert || 'unknown';
    if (!held && !missing.includes(name)) missing.push(name);
  });
  if (record.equipmentId && missing.length > 0) {
    showScanStatus(`This record was made with ${record.equipmentId} (certificate ${missing.join(', ')}), which is no longer among the scans. Scan ${missing.length === 1 ? 'that certificate' : 'those certificates'} again before saving, or the corrections can't be worked out.`, true);
  }
}

// --- Boot: restore saved tabs, or start with one blank worksheet ---
// HISTORY_KEY is needed here too (not just TABS_STATE_KEY) — tab panels
// read the shared scan history synchronously via loadHistory() the
// moment they're created (createTabPanel populates the "Reference
// equipment" dropdown), so it has to already be hydrated by this point.
// SETTINGS_KEY is where a new worksheet gets its technician from.
// CUSTOMERS_KEY is the folders the tabs are filed under, and
// UUT_DATABASE_KEY is only read to know which reading photos a saved
// record still refers to (history.js's photoIdsInUse).
// WORKSHEET_TEMPLATES_KEY is the templates a worksheet can be made from.

(async () => {
  await hydrateStorage([HISTORY_KEY, TABS_STATE_KEY, CUSTOMERS_KEY, UUT_DATABASE_KEY, SETTINGS_KEY, WORKSHEET_TEMPLATES_KEY]);
  ensureRecordIds();

  const savedTabsState = loadTabsState();
  const knownCustomerIds = new Set(loadCustomers().map((c) => c.id));
  if (savedTabsState && Array.isArray(savedTabsState.tabs) && savedTabsState.tabs.length > 0) {
    savedTabsState.tabs.forEach((tabState) => {
      const id = tabState.id || makeTabId();
      const root = tabTemplate.content.firstElementChild.cloneNode(true);
      root.classList.add('hidden');
      tabPanelsEl.appendChild(root);
      const api = createTabPanel(id, root, tabState, saveTabsState);
      // A folder that no longer exists leaves its worksheets unfiled.
      const customerId = knownCustomerIds.has(tabState.customerId) ? tabState.customerId : null;
      tabInstances.push({ id, root, chipEl: null, api, customerId });
    });
    const wantActive = tabInstances.find((t) => t.id === savedTabsState.activeTabId) || tabInstances[0];
    // The folder that opens is the one the last-used worksheet is in.
    activeCustomerId = wantActive.customerId;
    renderCustomerSelect();
    renderTabStrip();
    setActiveTab(wantActive.id);
  } else {
    renderCustomerSelect();
    addTab(null);
  }

  // --- Complete a "Use in a worksheet" handoff from the Scans page ---
  // See history.js's PENDING_WORKSHEET_EQUIP_KEY comment — opens a fresh
  // tab with that equipment pre-selected rather than touching whatever
  // tabs were already open.
  const pendingEquip = getPendingWorksheetEquip();
  if (pendingEquip && pendingEquip.equipmentId) {
    clearPendingWorksheetEquip();
    // The new worksheet's table starts on that scan's first certificate
    // that is still good.
    const scan = loadHistory().find((entry) => entry.id === pendingEquip.equipmentId && entry.cert === pendingEquip.equipmentCert);
    const start = scanCertificates(scan).find((certificate) => !isCalibrationDue(certificate.due));
    addTab({ equipmentId: pendingEquip.equipmentId, tables: start ? [{ cert: start.cert }] : undefined });
  }

  // --- Complete an "Edit" handoff from the Records page ---
  const pendingRecordId = getPendingWorksheetRecord();
  if (pendingRecordId) {
    clearPendingWorksheetRecord();
    const record = loadUutDatabase().find((r) => r && r.id === pendingRecordId);
    if (record) openRecordAsWorksheet(record);
  }

  // --- A customer's equipment sticker scanned in the Lab Log ---
  // In the worksheet that's open if there's nothing on it yet, or else a
  // new one.
  const sticker = takePendingScan('customer');
  if (sticker) {
    if (!activeTab().api.isBlank()) addTab(null);
    takeCustomerSticker({ url: new URL(sticker.url), says: sticker.says });
  }

  pullWaitingItems();
})();
