// Rauchtest: lädt die gebaute Seite in jsdom und spielt ein paar Züge über die Buttons.
// Aufruf: node holdem/test/ui-smoke.mjs dist/holdem.html   (vorher: node holdem/build.mjs)
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';

const html = readFileSync(process.argv[2], 'utf8');
const dom = new JSDOM(html, {
  url: 'http://localhost/',
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  beforeParse(w) {
    // Die Bots denken im Test 10-mal schneller; der Doppel-Tap-Schutz misst echte Zeit und bleibt unberührt.
    const st = w.setTimeout.bind(w);
    w.setTimeout = (fn, ms, ...a) => st(fn, (ms ?? 0) / 10, ...a);
  },
});
const w = dom.window;
const d = w.document;
const errors = [];
w.addEventListener('error', (e) => errors.push(e.message));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (id) => d.getElementById(id);

let turns = 0;
let hands = 0;
const t0 = Date.now();
while (Date.now() - t0 < 90000 && (turns < 14 || hands < 2)) {
  await sleep(200);
  if (!$('nextRow').hidden) {
    hands++;
    console.log(`Hand ${hands} fertig:`, $('msg').textContent);
    await sleep(500); // Doppel-Tap-Schutz
    $('bNext').click();
    continue;
  }
  const st = $('dockStatus').textContent;
  if (!st.startsWith('Du bist dran')) continue;
  turns++;
  console.log(
    `Zug ${turns}:`, st,
    '| Call:', $('bCall').textContent,
    '| Raise:', $('bRaise').textContent,
    '| Board:', d.querySelectorAll('#board .card').length,
    '| Hand:', d.querySelectorAll('#me .card').length,
  );
  // Ein sofortiger Tap darf nichts auslösen (Doppel-Tap-Schutz) ...
  $('bCall').click();
  $('bFold').click();
  if (!$('dockStatus').textContent.startsWith('Du bist dran')) {
    console.log('FEHLER: Tap direkt nach Freischaltung wurde ausgeführt');
    process.exit(1);
  }
  await sleep(500); // ... erst danach zählt er.
  const pick = turns % 4;
  if (pick === 1 && !$('bRaise').disabled) {
    $('bRaise').click();
    // Kurzer Stack: Raise ist nur All-in und wird sofort ausgeführt, ohne Panel. Das ist kein Doppel-Tap-Fehler.
    if ($('raisePanel').hidden) {
      console.log('  Raise war nur All-in und wurde direkt ausgeführt');
      continue;
    }
    console.log('  Raise-Panel offen:', !$('raisePanel').hidden, '->', $('bRaise').textContent);
    $('presets').querySelector('[data-p="1"]')?.click();
    console.log('  Pot-Preset:', $('bRaise').textContent);
    $('bRaise').click(); // zweiter Tap sofort nach dem Öffnen: wird ignoriert
    if ($('raisePanel').hidden) {
      console.log('FEHLER: Raise wurde per Doppel-Tap bestätigt');
      process.exit(1);
    }
    await sleep(500);
    $('bRaise').click();
  } else if (pick === 2 && !$('bFold').disabled) {
    $('bFold').click();
  } else {
    $('bCall').click();
  }
}
console.log('Hände gespielt:', hands, '| Züge:', turns);
console.log('Gespeicherte Hände:', JSON.parse(w.localStorage.getItem('holdem.stats.v1') || '[]').length);
console.log('Sitze:', d.querySelectorAll('#opps .seat').length, '| Fehler:', errors);
// Bot-Bilanz: gespeicherte Werte müssen Gewinne UND Verluste enthalten.
const bots = JSON.parse(w.localStorage.getItem('holdem.bots.v1') || '{}');
const rows = Object.values(bots);
const lost = rows.reduce((t, r) => t + r.lost, 0);
const wonSum = rows.reduce((t, r) => t + r.won, 0);
console.log(`Bot-Bilanz: ${rows.length} Bots | gewonnen ${wonSum} | verloren ${lost}`);
if (!rows.length || lost <= 0) throw new Error('Bot-Statistik zählt keine Verluste');
w.close();

process.exit(errors.length || turns < 5 ? 1 : 0);
