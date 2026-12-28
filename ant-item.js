// ant-item.js — a customer's equipment on a worksheet. Its sticker is
// scanned (ant-link.js), and what the A.N.T website has on the item goes
// into the worksheet's UUT info and the questions of its template that ask
// for the same things. Loaded by interpolate.html ahead of interpolate.js.
//
// Online, that happens as soon as the sticker is scanned. With no internet
// the worksheet waits: only what the sticker itself says is filled in, the
// person keys in what they need, and the website is asked once the app is
// online again (interpolate.js's pullWaitingItems).
//
// The rule, either way: nothing that was keyed in is replaced without
// asking. A blank box is filled in. One that already says the same is left
// alone. One that says something else is shown beside what the website has,
// and only replaced if the person says so.
//
// Two parts, both under one global, AntItem:
//   - Which box each detail goes in, and comparing the two. No DOM: Node's
//     tests load this file too.
//   - createStrip: the top of a worksheet's UUT info, with the scan button
//     and what came of the scan.

(function (global) {
  'use strict';

  // ---------- an item's details ----------

  // By the names the website gives them (A.N.T's webSite.ts,
  // WORKSHEET_FIELDS), with what they're called here, in the order they're
  // listed. No SR: on a worksheet that is the UUT's scale resolution, read
  // off the instrument, and A.N.T's "SR" is something else.
  const DETAILS = [
    ['customer', 'Customer'],
    ['description', 'Description'],
    ['make', 'Maker'],
    ['model', 'Model'],
    ['serial_no', 'Serial No.'],
    ['tag_no', 'Tag No.'],
    ['measuring_range', 'Measuring range'],
    ['calibration_range', 'Calibration range'],
    ['tolerance', 'Tolerance'],
    ['set_pressure', 'Set pressure'],
    ['location', 'Location'],
    ['interval', 'Calibration interval'],
    ['address', 'Address'],
    ['address1', 'Address'],
    ['address2', 'Address'],
    ['address3', 'Address'],
  ];
  const DETAIL_NAMES = new Map(DETAILS);
  // Asked for by a template's questions, but not worth a line of their own
  // on a worksheet that doesn't ask.
  const UNLISTED = ['address', 'address1', 'address2', 'address3'];

  const text = (v) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim());
  // "Model", "Serial No.": either ends a sentence with one full stop.
  const ended = (s) => (s.endsWith('.') ? s : `${s}.`);

  // Both give { id, values: { [detail]: text }, custom: [{ label, value }] }.
  function itemFromWebsite(data) {
    const values = {};
    DETAILS.forEach(([key]) => { values[key] = text(data.fields && data.fields[key]); });
    values.customer = text(data.customer);
    const lines = [0, 1, 2].map((n) => text(Array.isArray(data.address) ? data.address[n] : ''));
    lines.forEach((line, n) => { values[`address${n + 1}`] = line; });
    values.address = lines.filter(Boolean).join(', ');
    const custom = (Array.isArray(data.custom) ? data.custom : [])
      .map((c) => ({ label: text(c && c.label), value: text(c && c.value) }))
      .filter((c) => c.label && c.value);
    return { id: text(data.id), values, custom };
  }

  function itemFromSticker(says) {
    const values = {};
    DETAILS.forEach(([key]) => { values[key] = text(says && says[key]); });
    return { id: text(says && says.id), values, custom: [] };
  }

  // ---------- which box a detail goes in ----------

  // A template's questions are known by their titles, as letters and digits
  // only and without what's in brackets: "MEAS. RANGE" is "measrange". Also
  // without a "UUT", "Instrument", "Equipment" or "Customer's" in front, so
  // "UUT MODEL" and "CUSTOMER'S TAG NO" are found too. Only titles that can
  // mean one thing are here: a question that isn't filled in is seen and
  // answered, a wrong answer that looks right may not be.
  const TITLES = {
    customer: ['customer', 'customername', 'nameofcustomer', 'client', 'clientname'],
    address1: ['address', 'address1', 'addressline1'],
    address2: ['address2', 'addressline2'],
    address3: ['address3', 'addressline3'],
    description: ['instrument', 'instrumentname', 'nameofinstrument', 'instrumenttype', 'typeofinstrument', 'description', 'descriptionofinstrument', 'itemdescription'],
    make: ['make', 'maker', 'manufacturer', 'brand'],
    model: ['model', 'modelno', 'modelnumber'],
    serial_no: ['serialno', 'serialnumber', 'serial', 'sn'],
    tag_no: ['tagno', 'tagnumber', 'tag'],
    // "Range" alone: the measuring range, or the calibration range of an
    // item that only has that.
    range: ['range'],
    measuring_range: ['measuringrange', 'measurementrange', 'measrange'],
    calibration_range: ['calibrationrange', 'calibratedrange', 'calrange'],
    tolerance: ['tolerance', 'limitsoferror', 'limitoferror'],
    set_pressure: ['setpressure'],
    location: ['location'],
    interval: ['interval', 'calibrationinterval', 'calinterval', 'requestedinterval'],
  };
  const DETAIL_BY_TITLE = new Map();
  Object.keys(TITLES).forEach((key) => TITLES[key].forEach((title) => DETAIL_BY_TITLE.set(title, key)));

  const squash = (s) => text(s).toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, '');

  function detailForTitle(title) {
    const name = squash(title);
    return DETAIL_BY_TITLE.get(name)
      || DETAIL_BY_TITLE.get(name.replace(/^(uut|unitundertest|instruments?|equipments?|customers?)/, ''))
      || null;
  }

  // Dates, tick boxes and grids are never filled in from the website. Nor is
  // anything by the name of one of the customer's own columns: their "Report
  // No" is an earlier job's, not this one's. Those are listed instead.
  const FILLABLE = ['short', 'paragraph', 'dropdown', 'radio'];
  // A section about the lab's own equipment, which has a maker, a model and
  // a serial number too.
  const REFERENCE_SECTION = /\b(reference|standards?|master|calibrators?)\b/i;

  // The template's questions that ask for one of an item's details, as
  // boxes (see compare). `items` is the form, `views` its questions on the
  // page (worksheet-templates.js's createQuestion). Only the first question
  // that asks for a detail: a second "MODEL" further down is likely
  // something else's.
  function questionBoxes(items, views) {
    const boxes = [];
    const taken = new Set();
    let skip = false;
    (Array.isArray(items) ? items : []).forEach((item) => {
      if (!item) return;
      if (item.type === 'section') {
        skip = REFERENCE_SECTION.test(item.title || '');
        return;
      }
      if (skip || !FILLABLE.includes(item.type)) return;
      const view = views.find((v) => v.item.id === item.id);
      const detail = detailForTitle(item.title);
      if (!view || !detail || taken.has(detail)) return;
      taken.add(detail);
      boxes.push({
        name: `q:${item.id}`,
        detail,
        ...(item.type === 'dropdown' || item.type === 'radio' ? { options: Array.isArray(item.options) ? item.options : [] } : {}),
        get: () => (typeof view.getValue() === 'string' ? view.getValue() : ''),
        set: (value) => view.setValue(value),
      });
    });
    // A form with one question for the address wants all of it there.
    const addressBoxes = boxes.filter((box) => /^address\d$/.test(box.detail));
    if (addressBoxes.length === 1) addressBoxes[0].detail = 'address';
    return boxes;
  }

  // ---------- comparing ----------

  // "12M", "12 months" and "1 year" are the same interval.
  function intervalMonths(s) {
    const match = /^(\d+)\s*(m|mths?|months?|y|yrs?|years?)?\.?$/.exec(s);
    if (!match) return null;
    return Number(match[1]) * (match[2] && match[2][0] === 'y' ? 12 : 1);
  }

  // How a detail reads once capitals, spaces and ways of typing the same
  // sign don't count: "0 – 10 Bar" and "0 to 10 bar" are the same range. A
  // serial number's dashes do count.
  function comparable(detail, value) {
    let s = text(value).normalize('NFKC').toLowerCase().replace(/[‐-―−]/g, '-').replace(/\+\s*\/\s*-/g, '±');
    if (detail === 'measuring_range' || detail === 'calibration_range') s = s.replace(/~|\.{2,3}|\bto\b/g, '-');
    if (detail === 'interval') {
      const months = intervalMonths(s);
      if (months !== null) return `${months} months`;
    }
    return s.replace(/\s+/g, '');
  }

  // "-", "N/A": there is none. As good as any answer in a blank box, but
  // nothing to offer in place of one that was keyed in.
  const NONE = /^(-+|n\/?a|n\.a\.?|nil|none)$/;

  // What an item has for a box: { detail, label, value }, or null if it has
  // nothing, or nothing that is one of the box's options.
  function detailFor(box, item) {
    let { detail } = box;
    if (detail === 'range') detail = item.values.measuring_range ? 'measuring_range' : 'calibration_range';
    let value = item.values[detail];
    if (value && box.options) {
      const wanted = comparable(detail, value);
      value = box.options.find((option) => comparable(detail, option) === wanted);
    }
    return value ? { detail, label: DETAIL_NAMES.get(detail), value } : null;
  }

  // An item against a worksheet. `boxes` are the worksheet's boxes, each
  // { name, detail, options?, get(), set(text) }; `filled` is what was put
  // in them from the sticker or the website earlier, by the box's name.
  // Gives:
  //   fill   — [{ box, value, ... }]: blank boxes, and ones still holding
  //            what was filled in before, not something keyed in;
  //   differ — [{ box, value, have, ... }]: boxes that say something else;
  //   rest   — [{ label, value }]: details the worksheet has no box for.
  function compare(boxes, item, filled) {
    const fill = [];
    const differ = [];
    const used = new Set();
    boxes.forEach((box) => {
      const found = detailFor(box, item);
      if (!found) return;
      used.add(found.detail);
      const same = (a, b) => comparable(found.detail, a) === comparable(found.detail, b);
      const have = text(box.get());
      if (have && same(have, found.value)) return;
      const earlier = filled && filled[box.name];
      if (!have || (earlier && same(have, earlier))) fill.push({ box, ...found });
      else if (!NONE.test(comparable(found.detail, found.value))) differ.push({ box, have, ...found });
    });
    const rest = DETAILS
      .filter(([key]) => item.values[key] && !used.has(key) && !UNLISTED.includes(key))
      .map(([key, label]) => ({ label, value: item.values[key] }))
      .concat(item.custom);
    return { fill, differ, rest };
  }

  // What differs, a line for each detail: the same thing keyed into two
  // boxes (UUT info and the template's own question) is asked about once.
  function differenceRows(differ) {
    const rows = [];
    differ.forEach((change) => {
      const row = rows.find((r) => r.label === change.label && r.have === change.have && r.value === change.value);
      if (row) row.changes.push(change);
      else rows.push({ label: change.label, have: change.have, value: change.value, changes: [change] });
    });
    return rows;
  }

  // "Model, Serial No. and Range", each once.
  function listNames(entries) {
    const names = [...new Set(entries.map((e) => e.label))];
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');
  }

  // ---------- the page ----------

  const SCAN_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3"/><path d="M16 4h3a1 1 0 0 1 1 1v3"/><path d="M20 16v3a1 1 0 0 1-1 1h-3"/><path d="M8 20H5a1 1 0 0 1-1-1v-3"/><line x1="4" y1="12" x2="20" y2="12"/></svg>';

  function mk(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  // The top of a worksheet's UUT info, in `host.el`, and the worksheet's
  // link to the customer's equipment that was scanned for it. `host` is
  // the worksheet (interpolate.js's createTabPanel):
  //   getBoxes()      its boxes as they are now (see compare)
  //   fill(changes)   puts [{ box, value }] in them, as one change
  //   onChange()      something here changed: the worksheet is kept again
  //   isSaved()       it's saved as a record: what's in its boxes was saved
  //                   on purpose, so all of it counts as keyed in, and
  //                   changes don't reach the record until it's saved again
  //   scan()          opens the camera
  //   onDifferences() there's something to ask: ask() when it suits
  //
  // The link (getState, kept with the worksheet and its record):
  //   { url, id, says, status, problem, offline, item, at, filled }
  // `says` is what the sticker says itself, `item` what the website has (null
  // until it's been reached, `at` when it was), and `status`:
  //   'waiting' — the website hasn't been reached yet: `problem` says why;
  //   'differs' — it has, and something keyed in is different: not decided
  //               yet, and nothing of the website's filled in meanwhile;
  //   'done'    — filled in, or decided;
  //   'missing' — the website doesn't know this sticker.
  const ANT_URL = /^https?:\/\/[^/]+\/e\/[A-Za-z0-9]{6,32}$/;
  const NEW_LINK = { url: '', id: '', says: {}, status: 'waiting', problem: '', offline: false, item: null, at: null, filled: {} };

  // A sticker's link as it's kept, the same however it was printed.
  const urlOf = (sticker) => `${sticker.url.origin}${sticker.url.pathname.replace(/\/+$/, '')}`;

  function createStrip(host, saved) {
    let link = saved && typeof saved.url === 'string' && ANT_URL.test(saved.url)
      ? { ...NEW_LINK, ...saved, filled: { ...(saved.filled || {}) } }
      : null;
    // Kept without what the website has: it has yet to be asked.
    if (link && !(link.item && link.item.values && Array.isArray(link.item.custom))) {
      link.item = null;
      if (link.status !== 'missing') link.status = 'waiting';
    }
    // Only while the page is open:
    let busy = false; // asking the website now
    let note = ''; // what just happened
    let first = []; // filled in from the sticker itself, to be named with the rest
    let asking = false; // the question is up
    let later = false; // "decide later" was the answer to it
    // The website turned the sign-in away (or there is none): what with.
    // There's no use trying by itself until that changes.
    let refusedAs = null;

    const known = () => link.item || itemFromSticker(link.says);
    const compareNow = (item) => compare(host.getBoxes(), item, host.isSaved() ? {} : link.filled);
    const wasRefused = () => refusedAs !== null && refusedAs === antSignIn();

    function changed() {
      render();
      host.onChange();
    }

    // Puts details in their boxes, remembering what was put there: a box
    // that still holds it later wasn't keyed in.
    function put(changes) {
      if (changes.length === 0) return;
      changes.forEach(({ box, value }) => { link.filled[box.name] = value; });
      host.fill(changes);
    }

    // The boxes that still hold what was filled in from the sticker or the
    // website.
    function untouched() {
      return host.getBoxes().filter((box) => link.filled[box.name] && text(box.get()) === text(link.filled[box.name]));
    }

    // Blanks those. What was keyed in stays.
    function clearFilled() {
      const boxes = untouched();
      link.filled = {};
      if (boxes.length > 0) host.fill(boxes.map((box) => ({ box, value: '' })));
    }

    // A sticker scanned for this worksheet (ant-link.js's readAntLink). What
    // it says itself is filled in at once; pull() gets the rest.
    function scan(sticker) {
      const url = urlOf(sticker);
      // Another item: what was filled in for the last one goes with it.
      if (link && link.url !== url) {
        clearFilled();
        link = null;
      }
      link = { ...NEW_LINK, filled: {}, ...(link || {}), url, says: sticker.says, status: 'waiting', problem: '', offline: false };
      if (sticker.says.id) link.id = sticker.says.id;
      later = false;
      note = '';
      first = compareNow(known()).fill;
      put(first);
      changed();
      return pull();
    }

    // Asks the website for the item, and fills it in or, where something
    // keyed in is different, has it asked about. `quiet`: a try the app
    // makes by itself, not shown unless something comes of it.
    async function pull(quiet) {
      if (!link) return;
      if (busy) {
        if (!quiet) render();
        return;
      }
      const asked = link;
      const wasDone = link.status === 'done';
      busy = true;
      note = '';
      if (!quiet) render();
      let item = null;
      let problem = null;
      try {
        item = itemFromWebsite(await fetchAntItem(new URL(link.url)));
      } catch (err) {
        problem = err;
      }
      busy = false;
      if (link !== asked) {
        // Taken off the worksheet meanwhile, or another one was scanned,
        // which had to wait for this.
        if (link) pull(quiet);
        return;
      }
      if (problem) {
        refusedAs = problem.kind === 'refused' ? antSignIn() : null;
        // Filled in before, and only being checked again: still filled in.
        if (wasDone) {
          note = problem.message;
          render();
          return;
        }
        const before = `${link.status}|${link.problem}`;
        link.status = problem.kind === 'missing' ? 'missing' : 'waiting';
        link.problem = problem.message;
        link.offline = problem.kind === 'offline';
        if (before === `${link.status}|${link.problem}`) render();
        else changed();
        return;
      }
      refusedAs = null;
      later = false;
      link.item = item;
      link.id = item.id || link.id;
      link.at = new Date().toISOString();
      link.problem = '';
      link.offline = false;
      const { fill, differ } = compareNow(item);
      if (differ.length === 0) {
        settle(fill, [], false);
        return;
      }
      link.status = 'differs';
      changed();
      host.onDifferences();
    }

    // Everything decided: `fill` goes in the blanks, and `replaced` (rows of
    // differenceRows) over what was keyed in. The rest stays as it is:
    // `kept`, whether that's anything different.
    function settle(fill, replaced, kept) {
      link.status = 'done';
      // Each detail is named once, for what's in the worksheet now: not one
      // from the sticker that was typed over since, nor one that's replaced
      // in another box.
      const still = untouched().map((box) => box.name);
      const filled = [...first.filter(({ box }) => still.includes(box.name)), ...fill]
        .filter(({ label }) => !replaced.some((row) => row.label === label));
      first = [];
      const parts = [
        filled.length > 0 ? ended(`Filled in ${listNames(filled)}`) : '',
        replaced.length > 0 ? ended(`Replaced ${listNames(replaced)}`) : '',
      ].filter(Boolean);
      if (parts.length === 0) parts.push(kept ? 'Nothing was replaced.' : 'Checked with A.N.T: nothing to change.');
      else if (host.isSaved()) parts.push('Press “Update record” below to save this in the record.');
      note = parts.join(' ');
      put([...fill, ...replaced.flatMap((row) => row.changes)]);
      changed();
    }

    // Shows what was keyed in beside what the website has, and replaces
    // only what's ticked, only if "Replace" is pressed.
    async function ask(bySelf) {
      if (!link || link.status !== 'differs' || asking) return;
      const asked = link;
      const { fill, differ } = compareNow(link.item);
      const rows = differenceRows(differ);
      if (rows.length === 0) {
        settle(fill, [], false);
        return;
      }
      const list = mk('div', 'ant-compare');
      const ticks = rows.map((row) => {
        const line = mk('label', 'ant-compare-row');
        const tick = mk('input');
        tick.type = 'checkbox';
        tick.checked = true;
        tick.setAttribute('aria-label', `Replace ${row.label}`);
        const values = mk('span', 'ant-compare-values');
        const value = (who, words, className) => {
          const part = mk('span', `ant-compare-value ${className}`);
          part.append(mk('span', 'ant-compare-who', who), mk('span', null, words));
          return part;
        };
        values.append(mk('span', 'ant-compare-name', row.label), value('Keyed in', row.have, 'ant-compare-mine'), value('A.N.T', row.value, 'ant-compare-theirs'));
        line.append(tick, values);
        list.appendChild(line);
        return tick;
      });
      if (fill.length > 0) list.appendChild(mk('p', 'delete-scope-note ant-compare-also', ended(`Blank now, and filled in either way: ${listNames(fill)}`)));
      asking = true;
      const answer = await askChoice({
        title: 'Replace what you keyed in?',
        note: `A.N.T has something different for ${link.id || 'this equipment'}. Only what's ticked is replaced.`,
        body: list,
        choices: [['Replace the ticked ones', 'replace', 'main'], ['Keep what I keyed in', 'keep'], ['Decide later', null, 'quiet']],
        waitMs: bySelf ? 600 : 0,
      });
      asking = false;
      if (link !== asked) return;
      if (!answer) {
        later = true;
        render();
        return;
      }
      const replaced = answer === 'replace' ? rows.filter((row, index) => ticks[index].checked) : [];
      settle(fill, replaced, replaced.length < rows.length);
    }

    function remove() {
      if (!window.confirm(`Remove ${link.id || 'this equipment'} from this worksheet?\n\nWhat was filled in for it is cleared. What you keyed in stays.`)) return;
      clearFilled();
      link = null;
      changed();
    }

    // The worksheet was laid out again, as another template: its questions
    // are filled in with what's known already.
    function refill() {
      if (!link) return;
      if (link.status !== 'differs') put(compareNow(known()).fill.filter(({ box }) => box.name.startsWith('q:')));
      render();
    }

    // Something was keyed in. If everything is now the same as on A.N.T,
    // there's nothing left to ask. (A box that's blank for the moment isn't
    // filled in from here: it may be about to be typed in again. Nor is the
    // strip drawn again: a line more or less would move the box that's being
    // typed in.)
    function noteTyping() {
      if (!link || link.status !== 'differs' || asking) return;
      const { fill, differ } = compareNow(link.item);
      if (differ.length === 0 && fill.length === 0) settle([], [], false);
    }

    function button(label, onPress, className) {
      const btn = mk('button', className || 'text-btn', label);
      btn.type = 'button';
      btn.addEventListener('click', onPress);
      return btn;
    }

    async function openPage() {
      note = 'Opening the A.N.T website…';
      render();
      try {
        await openAntLink(new URL(link.url));
        note = '';
      } catch (err) {
        note = err.message;
      }
      render();
    }

    // Where things stand, in words, and the button that goes with it.
    function standing() {
      const id = link.id || 'this equipment';
      if (busy) return { look: 'busy', words: `Getting the details of ${id} from A.N.T…` };
      if (link.status === 'missing') return { look: 'err', words: link.problem, press: ['Try again', () => pull()] };
      if (link.status === 'waiting') {
        const why = link.offline
          ? `No internet. The details of ${id} are filled in once the app is online again.`
          : `${link.problem}${wasRefused() ? '' : ' The app keeps trying.'}`;
        return { look: 'warn', words: `${why} Key in what you need now: nothing you key in is replaced without asking you.`, press: ['Try now', () => pull()] };
      }
      const { fill, differ } = compareNow(known());
      const different = differenceRows(differ);
      if (link.status === 'differs') {
        // What was different has been cleared since: it's only to fill in.
        if (different.length === 0) return { look: 'warn', words: ended(`A.N.T has what's blank here: ${listNames(fill)}`), press: ['Fill in', () => ask(false)] };
        return { look: 'warn', words: `${ended(`A.N.T has something different for ${listNames(different)}`)} Nothing has been replaced.`, press: ['Compare', () => ask(false)] };
      }
      // Decided already: said, not asked again.
      const own = different.map((row) => `${row.label} (A.N.T: ${row.value})`).join(', ');
      return { look: 'ok', words: [note || `Filled in from A.N.T, ${formatSavedAt(link.at)}.`, own && `Keyed in differently: ${own}.`].filter(Boolean).join(' '), said: true, press: ['Check again', () => pull()] };
    }

    function render() {
      const { el } = host;
      el.textContent = '';
      if (!link) {
        el.className = 'ant-strip';
        const scanBtn = button('', host.scan, 'customer-add-btn');
        scanBtn.innerHTML = SCAN_ICON;
        scanBtn.append(' Scan customer equipment');
        el.append(scanBtn, mk('span', 'ant-strip-hint', 'Its QR sticker fills in the details below from A.N.T.'));
        return;
      }
      const now = standing();
      el.className = `ant-strip ant-strip-linked ant-strip-${now.look}`;
      const item = known();
      const title = mk('p', 'ant-strip-title', link.id || 'Customer equipment');
      if (item.values.description) title.appendChild(mk('span', null, ` — ${item.values.description}`));
      const words = mk('p', 'ant-strip-words', now.words);
      words.setAttribute('role', 'status');
      el.append(title, words);
      if (note && !now.said && !busy) el.appendChild(mk('p', 'ant-strip-words', note));

      // What the worksheet has no box for is still part of what's known.
      const rest = compareNow(item).rest.filter((d) => d.label !== DETAIL_NAMES.get('description'));
      if (rest.length > 0) {
        const list = mk('dl', 'ant-strip-details');
        rest.forEach(({ label, value }) => list.append(mk('dt', null, label), mk('dd', null, value)));
        el.appendChild(list);
      }

      const actions = mk('div', 'ant-strip-actions');
      if (now.press) actions.appendChild(button(now.press[0], now.press[1], now.look === 'ok' ? 'text-btn' : 'rescan-btn'));
      actions.append(button('Scan another', host.scan), button('Open on the website', openPage), button('Remove', remove));
      el.appendChild(actions);
    }

    render();

    return {
      scan,
      pull,
      ask,
      refill,
      noteTyping,
      // Waiting for the website, and worth the app trying by itself.
      isWaiting: () => Boolean(link) && link.status === 'waiting' && !wasRefused(),
      // Differences nobody has been asked about since the page was opened.
      wantsAnswer: () => Boolean(link) && link.status === 'differs' && !later && !asking,
      hasDifferences: () => Boolean(link) && link.status === 'differs',
      // For the section's one line while it's folded.
      summary() {
        if (!link) return '';
        return { waiting: 'waiting for A.N.T', differs: 'different on A.N.T' }[link.status] || '';
      },
      // Whether a box, by its name, still holds what was filled in.
      isUntouched: (name) => Boolean(link) && untouched().some((box) => box.name === name),
      getUrl: () => (link ? link.url : ''),
      getId: () => (link ? link.id : ''),
      getState: () => (link ? { ...link, filled: { ...link.filled } } : null),
      // For the saved record: the equipment number and what the worksheet
      // has no box for. Not the customer's own columns, whose names mean
      // what the customer means by them. Null with no sticker scanned.
      recordDetails() {
        if (!link) return null;
        return [
          ...(link.id ? [{ label: 'Equipment No.', value: link.id }] : []),
          ...compareNow({ ...known(), custom: [] }).rest,
        ];
      },
    };
  }

  global.AntItem = { itemFromWebsite, itemFromSticker, detailForTitle, questionBoxes, comparable, compare, differenceRows, listNames, urlOf, createStrip };
})(typeof window !== 'undefined' ? window : globalThis);
