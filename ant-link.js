// ant-link.js — an A.N.T equipment sticker: its QR code is a link to the
// item on the A.N.T website, https://<site>/e/<code>. A phone's own camera
// opens that page for anyone, with the item's basic details. Scanned here,
// it opens it signed in as you, with everything: the app asks the website
// for a one-off ticket with its own sign-in, then opens the page with the
// ticket after "#t=" (the website checks the sign-in with this app's server,
// on the same Pi, so nobody signs in twice).
//
// Newer stickers hold the item's basic details too, a line each
// ("CNN Industrial - Customer Equipment", "Equip No: CA14731", ...; before
// A.N.T 1.4.26 "ID: CA14731", "S/N: 61225683", ...), and the link. With no
// internet, or when the page can't be opened, those details are shown
// instead. Older stickers hold the link alone.
//
// Only the site this app's server names (antWebUrl, from /me) is ever shown
// the sign-in. A link to anywhere else is turned away.
//
// Loaded after history.js (loadServerConfig, refreshServerAccount) on the
// pages that scan.

const ANT_LINK_PATH = /^\/e\/[A-Za-z0-9]{6,32}\/?$/;

// A decoded QR (qr-decode.js) as an A.N.T sticker, or null:
// { url, details } with details the other lines (none on an older
// sticker). The link is found on any line, not only the last, and an http
// one counts too: either way it's a customer's item, never CNN's own
// equipment, and openAntLink says why it won't open a link that isn't
// the A.N.T website. Every scanning page checks this first, so a
// sticker's "ID: ..." lines are never read as a CNN equipment label.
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
    if (ANT_LINK_PATH.test(url.pathname)) return { url, details: lines.filter((_, j) => j !== i) };
  }
  return null;
}

// What to do with a scanned sticker: open its page, or show the details it
// holds when there's no internet or the page can't be opened. `say(text,
// isError)` is the page's status line.
async function scanAntSticker(link, say) {
  const show = (note) => window.alert(`${link.details.join('\n')}\n\n${note}`);
  if (link.details.length && navigator.onLine === false) {
    say('No internet: showing the details on the sticker.', false);
    show('No internet: these are the details on the sticker. Scan again when online to open the website.');
    return;
  }
  say('Opening the equipment on the A.N.T website…', false);
  try {
    await openAntLink(link.url);
  } catch (err) {
    say(err.message, true);
    if (link.details.length) show(err.message);
    else window.alert(err.message);
  }
}

function antWebsite() {
  const config = loadServerConfig();
  return config && typeof config.antWebUrl === 'string' ? config.antWebUrl.replace(/\/+$/, '') : '';
}

// Opens the item's page, signed in. Throws an Error with what to tell the
// person if it can't.
async function openAntLink(url) {
  let site = antWebsite();
  // Signed in before the server knew the website: ask it again.
  if (!site) {
    try {
      await refreshServerAccount();
    } catch {
      // Offline: dealt with below.
    }
    site = antWebsite();
  }
  const config = loadServerConfig();
  if (!config || !config.token || config.signedOut) {
    throw new Error('Sign in to the shared server first (Settings), then scan the sticker again.');
  }
  if (!site) {
    throw new Error("The shared server doesn't have the A.N.T website's address yet. Ask an admin to add \"antWebUrl\" to its config.");
  }
  if (url.origin !== new URL(site).origin) {
    throw new Error(`This QR code links to ${url.host}, which isn't the A.N.T website (${new URL(site).host}).`);
  }
  let response;
  try {
    response = await fetch(`${site}/api/staff-ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.token}` },
    });
  } catch {
    throw new Error("Couldn't reach the A.N.T website. Check the connection and scan again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || typeof data.ticket !== 'string') {
    throw new Error((data && data.error) || `The A.N.T website answered ${response.status}.`);
  }
  // The Android app hands a page on another site to the phone's browser.
  window.location.href = `${url.origin}${url.pathname}#t=${data.ticket}`;
}
