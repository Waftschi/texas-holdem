// Karten, Handbewertung und Monte-Carlo-Equity.
// Eine Karte ist eine Zahl 0..51: rank = c % 13 (0 = Zwei … 12 = Ass), suit = floor(c / 13).

export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
// ︎ erzwingt die Text-Darstellung (kein Emoji) auf iOS.
export const SUITS = ['♠︎', '♥︎', '♦︎', '♣︎'];
export const SUIT_NAMES = ['Pik', 'Herz', 'Karo', 'Kreuz'];

export const rankOf = (c: number): number => c % 13;
export const suitOf = (c: number): number => Math.floor(c / 13);
export const isRed = (c: number): boolean => {
  const s = suitOf(c);
  return s === 1 || s === 2;
};

export function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function newDeck(): number[] {
  return shuffle(Array.from({ length: 52 }, (_, i) => i));
}

const BASE4 = 13 ** 4;
const BASE5 = 13 ** 5;

/** Handkategorie eines Scores: 0 Hohe Karte, 1 Paar, 2 Zwei Paare, … 8 Straight Flush. */
export const handCategory = (score: number): number => Math.floor(score / BASE5);

export const HAND_NAMES = [
  'Hohe Karte',
  'Paar',
  'Zwei Paare',
  'Drilling',
  'Straße',
  'Flush',
  'Full House',
  'Vierling',
  'Straight Flush',
];

/** Kategorie (0..8) steht ganz vorne, danach bis zu fünf Tiebreaker-Ränge in Basis 13. */
function enc(cat: number, tb: number[]): number {
  let v = cat;
  for (let i = 0; i < 5; i++) v = v * 13 + (tb[i] ?? 0);
  return v;
}

/** Höchste Karte einer Straße in einer Rang-Bitmaske, sonst -1. Das Rad (A-2-3-4-5) zählt als 5-hoch. */
function straightHigh(mask: number): number {
  for (let h = 12; h >= 4; h--) {
    const need = 0b11111 << (h - 4);
    if ((mask & need) === need) return h;
  }
  const wheel = (1 << 12) | 0b1111;
  if ((mask & wheel) === wheel) return 3;
  return -1;
}

/** Beste Fünf-Karten-Hand aus 5 bis 7 Karten. Höherer Wert = bessere Hand. */
export function bestHand(cards: number[]): number {
  const rc = new Array<number>(13).fill(0);
  const sc = [0, 0, 0, 0];
  const sm = [0, 0, 0, 0];
  let all = 0;
  for (const c of cards) {
    const r = c % 13;
    const s = (c / 13) | 0;
    rc[r]++;
    sc[s]++;
    sm[s] |= 1 << r;
    all |= 1 << r;
  }

  let fs = -1;
  for (let s = 0; s < 4; s++) if (sc[s] >= 5) fs = s;
  if (fs >= 0) {
    const h = straightHigh(sm[fs]);
    if (h >= 0) return enc(8, [h]);
  }

  let quad = -1;
  const trips: number[] = [];
  const pairs: number[] = [];
  for (let r = 12; r >= 0; r--) {
    if (rc[r] === 4) quad = r;
    else if (rc[r] === 3) trips.push(r);
    else if (rc[r] === 2) pairs.push(r);
  }

  const kick = (excl: number[], n: number): number[] => {
    const out: number[] = [];
    for (let r = 12; r >= 0 && out.length < n; r--) if (rc[r] > 0 && !excl.includes(r)) out.push(r);
    return out;
  };

  if (quad >= 0) return enc(7, [quad, ...kick([quad], 1)]);

  if (trips.length >= 1 && (trips.length >= 2 || pairs.length >= 1)) {
    const second = trips.length >= 2 ? Math.max(trips[1], pairs.length ? pairs[0] : -1) : pairs[0];
    return enc(6, [trips[0], second]);
  }

  if (fs >= 0) {
    const top: number[] = [];
    for (let r = 12; r >= 0 && top.length < 5; r--) if (sm[fs] & (1 << r)) top.push(r);
    return enc(5, top);
  }

  const sh = straightHigh(all);
  if (sh >= 0) return enc(4, [sh]);

  if (trips.length) return enc(3, [trips[0], ...kick([trips[0]], 2)]);
  if (pairs.length >= 2) return enc(2, [pairs[0], pairs[1], ...kick([pairs[0], pairs[1]], 1)]);
  if (pairs.length === 1) return enc(1, [pairs[0], ...kick([pairs[0]], 3)]);
  return enc(0, kick([], 5));
}

export function handName(score: number): string {
  const cat = Math.floor(score / BASE5);
  if (cat === 8 && Math.floor(score / BASE4) % 13 === 12) return 'Royal Flush';
  return HAND_NAMES[cat];
}

/** Chen-Formel: grobe Starthand-Stärke, AA = 20, 72o ≈ -1. */
export function chen(hole: number[]): number {
  const [a, b] = hole;
  const hi = Math.max(rankOf(a), rankOf(b));
  const lo = Math.min(rankOf(a), rankOf(b));
  const pts = (r: number) => (r === 12 ? 10 : r === 11 ? 8 : r === 10 ? 7 : r === 9 ? 6 : (r + 2) / 2);
  let s = pts(hi);
  if (hi === lo) return Math.max(5, Math.ceil(s * 2));
  if (suitOf(a) === suitOf(b)) s += 2;
  const gap = hi - lo - 1;
  s -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
  if (gap <= 1 && hi < 10) s += 1;
  return Math.ceil(s);
}

/**
 * Passt eine Gegnerhand zu jemandem, der gesetzt hat?
 * Level 0 = jede Hand, 1 = hat gesetzt oder erhöht, 2 = hat groß gesetzt oder re-raised.
 */
function inRange(a: number, b: number, board: number[], level: number): boolean {
  if (level <= 0) return true;
  if (board.length < 3) return chen([a, b]) >= (level === 1 ? 7 : 9);
  const s = bestHand([a, b].concat(board));
  const cat = Math.floor(s / BASE5);
  if (level === 1) return cat >= 1 || chen([a, b]) >= 10;
  return cat >= 2 || (cat === 1 && Math.floor(s / BASE4) % 13 >= 9);
}

/**
 * Die 169 Starthand-Klassen nach Stärke, beste zuerst (s = suited, o = offsuit).
 * Einmal per Simulation berechnet: Gewinnchance gegen einen und gegen drei zufällige Gegner, heads-up etwas stärker gewichtet.
 */
export const HAND_ORDER =
  'AA KK QQ JJ TT 99 AKs AQs 88 AKo AJs KQs ATs AQo 77 KJs AJo A9s KTs QJs KQo A8s ATo QTs 66 K9s KJo A7s KTo A6s JTs A9o QJo A5s A8o A4s QTo 55 Q9s K8s A3s K7s A7o K9o A2s K6s J9s A5o Q8s JTo K5s T9s A6o K8o J8s Q9o 44 A4o K4s A3o Q7s K3s Q6s J9o T8s A2o Q8o K7o 98s K2s T9o Q5s 33 K6o J7s T7s J8o K5o Q4s K4o 97s Q3s J6s 87s Q7o T8o 98o Q6o K3o Q2s J4s T6s 96s J5s J7o K2o 22 J3s 86s Q5o J2s T7o 76s 97o Q4o T5s 95s J6o Q3o T4s 85s T3s 75s 65s 87o T6o Q2o T2s J5o 96o 54s J4o 86o 94s 84s 74s 64s 76o 93s 92s J3o T5o J2o T4o 73s 75o 95o 53s 85o 83s T3o 65o 63s 82s 43s T2o 94o 62s 52s 74o 54o 72s 93o 42s 84o 64o 32s 92o 73o 53o 83o 63o 82o 43o 62o 42o 52o 72o 32o';

/** Klasse einer Starthand als Zahl 0..168 (13 × 13: Paare auf der Diagonale, suited oberhalb, offsuit unterhalb). */
export function handKey(a: number, b: number): number {
  const h = Math.max(rankOf(a), rankOf(b));
  const l = Math.min(rankOf(a), rankOf(b));
  return suitOf(a) === suitOf(b) || h === l ? h * 13 + l : l * 13 + h;
}

/** Je Klasse: Anteil aller Starthände (nach Kombinationen), der besser ist, plus die halbe eigene Klasse. 0 = AA, 1 = 32o. */
const PRE_PCT: Float64Array = (() => {
  const R = '23456789TJQKA';
  const pct = new Float64Array(169);
  let done = 0;
  for (const name of HAND_ORDER.split(' ')) {
    const h = R.indexOf(name[0]);
    const l = R.indexOf(name[1]);
    const combos = h === l ? 6 : name[2] === 's' ? 4 : 12;
    pct[h === l || name[2] === 's' ? h * 13 + l : l * 13 + h] = (done + combos / 2) / 1326;
    done += combos;
  }
  return pct;
})();

/** Wie gut ist die Starthand? 0 = beste (AA), 1 = schlechteste (32o). „Top 20 %“ heißt prePct(hole) <= 0.2. */
export const prePct = (hole: number[]): number => PRE_PCT[handKey(hole[0], hole[1])];

/**
 * Monte-Carlo: teilt `iters`-mal zufällig Board und Gegnerhände aus und zählt,
 * wie oft `hole` gewinnt (Split-Pots zählen anteilig). Ergebnis 0..1.
 * `levels` (optional) schränkt die Hände einzelner Gegner auf deren Setz-Range ein.
 * `ranges` (optional) schränkt sie zusätzlich auf ihre vermutete Preflop-Range ein: Anteil der besten Starthände (0..1, 1 = alle).
 */
export function equity(hole: number[], board: number[], nOpp: number, iters: number, levels?: number[], ranges?: number[]): number {
  const used = new Set<number>([...hole, ...board]);
  const deck: number[] = [];
  for (let c = 0; c < 52; c++) if (!used.has(c)) deck.push(c);
  const needBoard = 5 - board.length;
  const draw = (i: number): void => {
    const j = i + Math.floor(Math.random() * (deck.length - i));
    const t = deck[i];
    deck[i] = deck[j];
    deck[j] = t;
  };
  let won = 0;
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < needBoard; i++) draw(i);
    for (let o = 0; o < nOpp; o++) {
      const base = needBoard + 2 * o;
      const lv = levels?.[o] ?? 0;
      const rg = ranges?.[o] ?? 1;
      for (let t = 0; t < (rg < 1 ? 80 : 40); t++) {
        draw(base);
        draw(base + 1);
        if ((rg >= 1 || PRE_PCT[handKey(deck[base], deck[base + 1])] <= rg) && (lv === 0 || inRange(deck[base], deck[base + 1], board, lv))) break;
      }
    }
    const full = board.concat(deck.slice(0, needBoard));
    const mine = bestHand(hole.concat(full));
    let ties = 1;
    let lost = false;
    for (let o = 0; o < nOpp; o++) {
      const a = deck[needBoard + 2 * o];
      const b = deck[needBoard + 2 * o + 1];
      const theirs = bestHand([a, b].concat(full));
      if (theirs > mine) {
        lost = true;
        break;
      }
      if (theirs === mine) ties++;
    }
    if (!lost) won += 1 / ties;
  }
  return won / iters;
}
