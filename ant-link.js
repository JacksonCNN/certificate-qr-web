// ant-link.js — a customer's equipment sticker, made by A.N.T: its QR code
// is a link to the item on the A.N.T website, https://<site>/e/<code>. A
// phone's own camera opens that page for anyone, with the item's basic
// details. Scanned here, it fills in a worksheet's UUT info with what the
// website has on the item (fetchAntItem below; ant-item.js, interpolate.js).
// The page itself can be opened from there too, signed in as you, with
// everything: the app asks the website for a one-off ticket with its own
// sign-in, then opens the page with the ticket after "#t=" (the website
// checks the sign-in with this app's server, on the same Pi, so nobody signs
// in twice).
//
// Newer stickers hold a few of the item's details too, a line each
// ("CNN Industrial - Customer Equipment", "Equip No: CA14731", ...; before
// A.N.T 1.4.26 "ID: CA14731", "S/N: 61225683", ...), and the link. With no
// internet, those are all there is to go by. Older stickers hold the link
// alone.
//
// Only the site this app's server names (antWebUrl, from /me) is ever shown
// the sign-in. A link to anywhere else is turned away.
//
// Loaded after history.js (loadServerConfig, refreshServerAccount) on the
// pages that scan.

const ANT_LINK_PATH = /^\/e\/([A-Za-z0-9]{6,32})\/?$/;
const ANT_TIMEOUT_MS = 12000;

// Every name a detail has been printed with on a sticker (A.N.T's
// qrLabelText.ts, over the versions), as letters and digits only, and the
// name the website gives it.
const ANT_STICKER_LABELS = {
  equipno: 'id', id: 'id', equipmentid: 'id',
  serial: 'serial_no', sn: 'serial_no', serialno: 'serial_no',
  tag: 'tag_no', tagno: 'tag_no',
  make: 'make',
  model: 'model',
  description: 'description',
  range: 'measuring_range', measuringrange: 'measuring_range',
  calibrationrange: 'calibration_range',
  tolerance: 'tolerance',
  setpressure: 'set_pressure',
  loc: 'location', location: 'location',
  interval: 'interval',
  customer: 'customer',
};

// What the sticker's own lines say about the item: { id, serial_no, ... },
// with only what it has.
function readStickerDetails(lines) {
  const says = {};
  lines.forEach((line) => {
    const match = /^([^:]{1,30}):\s*(.+)$/.exec(line);
    const key = match && ANT_STICKER_LABELS[match[1].toLowerCase().replace(/[^a-z0-9]+/g, '')];
    if (key && says[key] === undefined) says[key] = match[2].trim();
  });
  return says;
}

// A decoded QR (qr-decode.js) as an A.N.T sticker, or null:
// { url, says } with says what its other lines say (nothing on an older
// sticker). The link is found on any line, not only the last, and an http
// one counts too: either way it's a customer's item, never CNN's own
// equipment, and antLinkProblem says why a link that isn't to the A.N.T
// website isn't used. This is checked first, before the other kinds of code
// (scanner.js's readScannedQr), so a sticker's "ID: ..." lines are never read
// as a CNN equipment label.
function readAntLink(code) {
  const lines = String((code && code.data) || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/^https?:\/\//i.test(lines[i])) continue;
    let url;
    try {
      url = new URL(lines[i]);
    } catch {
      continue;
    }
    if (!ANT_LINK_PATH.test(url.pathname)) continue;
    return { url, says: readStickerDetails(lines.filter((_, j) => j !== i)) };
  }
  return null;
}

function antWebsite() {
  const config = loadServerConfig();
  return config && typeof config.antWebUrl === 'string' ? config.antWebUrl.replace(/\/+$/, '') : '';
}

// Which website, and whose sign-in, a request goes out with. One that was
// refused is only worth sending again by itself once this has changed.
function antSignIn() {
  const config = loadServerConfig();
  return `${antWebsite()} ${config && !config.signedOut ? config.token : ''}`;
}

// Why this link can't be used, when that's already known: it's to another
// site. '' if it's the A.N.T website's, or that isn't known yet.
function antLinkProblem(url) {
  const site = antWebsite();
  if (!site || url.origin === new URL(site).origin) return '';
  return `This QR code links to ${url.host}, which isn't the A.N.T website (${new URL(site).host}).`;
}

// What went wrong with the website, in words, and which kind of problem:
//   'offline'     — no internet;
//   'unreachable' — it didn't answer, or not properly: may work later;
//   'refused'     — not signed in, say: something has to be done first;
//   'missing'     — it has no such item: trying again won't help.
function antError(kind, message) {
  const err = new Error(message);
  err.kind = kind;
  return err;
}

// The website's address and this phone's sign-in, for a sticker's link.
async function antAccess(url) {
  if (navigator.onLine === false) throw antError('offline', 'No internet.');
  let site = antWebsite();
  let reached = true;
  // Signed in before the server knew the website: ask it again.
  if (!site) {
    try {
      await refreshServerAccount();
    } catch {
      reached = false;
    }
    site = antWebsite();
  }
  const config = loadServerConfig();
  if (!config || !config.token || config.signedOut) {
    throw antError('refused', 'Sign in to the shared server first (Settings).');
  }
  if (!site && !reached) throw antError('unreachable', "Couldn't reach the shared server.");
  if (!site) {
    throw antError('refused', "The shared server doesn't have the A.N.T website's address yet. Ask an admin to add \"antWebUrl\" to its config.");
  }
  const problem = antLinkProblem(url);
  if (problem) throw antError('missing', problem);
  return { site, token: config.token };
}

// One request to the website with the app's own sign-in. Resolves to what
// it sent back, or rejects with an antError.
async function antRequest(url, method, path) {
  const { site, token } = await antAccess(url);
  let response;
  try {
    response = await fetch(`${site}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(ANT_TIMEOUT_MS),
    });
  } catch {
    throw antError('unreachable', "Couldn't reach the A.N.T website.");
  }
  const data = await response.json().catch(() => null);
  if (response.ok) {
    if (data && typeof data === 'object') return data;
    // Something else answered: a Wi-Fi's own sign-in page, say.
    throw antError('unreachable', "The A.N.T website's answer couldn't be read.");
  }
  const message = (data && data.error) || `The A.N.T website answered ${response.status}.`;
  if (response.status === 404) throw antError('missing', message);
  if (response.status === 401) {
    // This app's own server says whether the phone is still signed in, and
    // the app asks to sign in again if it isn't.
    refreshServerAccount().catch(() => {});
    throw antError('refused', message);
  }
  throw antError(response.status === 429 || response.status === 403 ? 'refused' : 'unreachable', message);
}

// What the website has on the item a sticker links to, as it sends it
// (A.N.T's webSite.ts, /api/staff-item): { id, customer, address, fields,
// custom }. ant-item.js makes sense of it.
async function fetchAntItem(url) {
  const data = await antRequest(url, 'GET', `/api/staff-item/${ANT_LINK_PATH.exec(url.pathname)[1]}`);
  if (typeof data.id !== 'string' || !data.fields) throw antError('unreachable', "The A.N.T website's answer couldn't be read.");
  return data;
}

// Opens the item's page, signed in. Rejects with what to tell the person if
// it can't.
async function openAntLink(url) {
  const data = await antRequest(url, 'POST', '/api/staff-ticket');
  if (typeof data.ticket !== 'string') throw antError('unreachable', "The A.N.T website's answer couldn't be read.");
  // The Android app hands a page on another site to the phone's browser.
  window.location.href = `${url.origin}${url.pathname}#t=${data.ticket}`;
}

// --- A question over the page ---
// With a few answers to choose from: `choices` is [[label, value, look], ...]
// with look 'main', 'quiet' or nothing. Resolves to the answer's value, or
// null for Escape or a press outside the box. `body` is an element shown
// between the words and the answers. `waitMs`: how long the answers can't be
// pressed for at first, for a question that comes up by itself and could be
// under a finger already on its way to something else.
function askChoice({ title, note, body, choices, waitMs }) {
  return new Promise((resolve) => {
    const dialog = document.createElement('div');
    dialog.className = 'delete-scope ask-choice';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', title);
    const box = document.createElement('div');
    box.className = 'delete-scope-box';
    box.tabIndex = -1;
    const heading = document.createElement('p');
    heading.className = 'delete-scope-title';
    heading.textContent = title;
    box.appendChild(heading);
    if (note) {
      const text = document.createElement('p');
      text.className = 'delete-scope-note';
      text.textContent = note;
      box.appendChild(text);
    }
    if (body) box.appendChild(body);
    let ready = !waitMs;
    const finish = (value) => {
      if (!ready) return;
      dialog.remove();
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') finish(null);
    };
    const buttons = choices.map(([label, value, look]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `delete-scope-btn${look === 'main' ? ' ask-choice-main' : look === 'quiet' ? ' delete-scope-cancel' : ''}`;
      btn.textContent = label;
      btn.dataset.answer = value === null ? '' : value;
      btn.addEventListener('click', () => finish(value));
      box.appendChild(btn);
      return btn;
    });
    if (waitMs) {
      dialog.classList.add('ask-choice-waiting');
      setTimeout(() => {
        ready = true;
        dialog.classList.remove('ask-choice-waiting');
      }, waitMs);
    }
    dialog.appendChild(box);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) finish(null);
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(dialog);
    // The box, not an answer: a key already being pressed doesn't answer it.
    (waitMs ? box : buttons[0]).focus();
  });
}
