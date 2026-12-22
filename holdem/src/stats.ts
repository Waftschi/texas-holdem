// Auswertung des eigenen Spiels: pro Hand ein kleiner Datensatz im localStorage, Kennzahlen werden beim Öffnen berechnet.
const KEY = 'holdem.stats.v1';
const MAX_HANDS = 2000;
const LOG_KEY = 'holdem.log.v1';

export interface HandLog {
  no: number;
  lines: string[];
}

export function saveLog(h: HandLog[]): void {
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(h));
  } catch {
    /* ignorieren */
  }
}

export function loadLog(): HandLog[] {
  try {
    const a = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

const TOUR_KEY = 'holdem.tournaments.v1';

/** Ein beendetes Turnier: Sieger bekommt den ganzen Preispool, alle anderen verlieren ihren Buy-in. */
export interface TournamentRec {
  won: number; // 1 = du hast gewonnen
  players: number;
  net: number; // Geld: Gewinn minus Buy-in, bei Niederlage −Buy-in
  hands: number;
}

export interface TournamentSummary {
  played: number;
  wins: number;
  net: number;
  best: number; // bester Turniergewinn
}

export function loadTournaments(): TournamentRec[] {
  try {
    const a = JSON.parse(localStorage.getItem(TOUR_KEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

export function addTournament(rec: TournamentRec): void {
  try {
    localStorage.setItem(TOUR_KEY, JSON.stringify([...loadTournaments(), rec].slice(-500)));
  } catch {
    /* Speicher gesperrt oder voll: das Spiel läuft trotzdem */
  }
}

export function summarizeTournaments(recs: TournamentRec[]): TournamentSummary | null {
  if (recs.length === 0) return null;
  return {
    played: recs.length,
    wins: recs.filter((r) => r.won).length,
    net: recs.reduce((t, r) => t + r.net, 0),
    best: Math.max(0, ...recs.map((r) => r.net)),
  };
}

const BOT_KEY = 'holdem.bots.v1';

/** Bilanz eines Bots über alle gespielten Hände (nach Name). */
export interface BotRec {
  hands: number;
  potsWon: number; // Hände mit Plus
  potsLost: number; // Hände mit Minus
  won: number; // Summe aller Gewinne (Chips)
  lost: number; // Summe aller Verluste (Chips)
  best: number; // größter Pot-Gewinn
  worst: number; // größter Verlust in einer Hand (negativ)
  human?: boolean; // ein Mensch, kein Bot
}

export type BotStats = Record<string, BotRec>;

export function loadBotStats(): BotStats {
  try {
    const o = JSON.parse(localStorage.getItem(BOT_KEY) || '{}');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

/** Trägt das Ergebnis einer Hand ein: `net` pro Botname = erhaltene Pots minus eigener Einsatz. */
export function addBotHand(nets: Record<string, number>, human = ''): void {
  try {
    const all = loadBotStats();
    for (const [name, net] of Object.entries(nets)) {
      const r = (all[name] ??= { hands: 0, potsWon: 0, potsLost: 0, won: 0, lost: 0, best: 0, worst: 0 });
      r.hands++;
      if (name === human) r.human = true;
      if (net > 0) {
        r.potsWon++;
        r.won += net;
        r.best = Math.max(r.best, net);
      } else if (net < 0) {
        r.potsLost++;
        r.lost += -net;
        r.worst = Math.min(r.worst, net);
      }
    }
    localStorage.setItem(BOT_KEY, JSON.stringify(all));
  } catch {
    /* Speicher gesperrt oder voll: das Spiel läuft trotzdem */
  }
}

/** Deine erste Preflop-Entscheidung einer Hand, für die Handauswahl. */
export interface PreRec {
  hand: string; // Starthand-Klasse, z. B. „AJo“, „98s“, „TT“
  pct: number; // Stärke: Anteil besserer Starthände (0 = AA, 1 = 32o)
  rec: number; // empfohlene Range an dieser Stelle (Anteil der besten Starthände)
  pos: 'early' | 'middle' | 'late' | 'blinds';
  act: 'fold' | 'call' | 'raise';
  open: boolean; // vor dir hat niemand erhöht
}

export interface HandRec {
  mode?: 'tournament' | 'cash'; // fehlt bei älteren Datensätzen
  vpip: number; // 1 = freiwillig Geld in den Pot (Call oder Raise preflop)
  pfr: number; // 1 = preflop erhöht
  bets: number; // Bets und Raises in der Hand
  calls: number;
  faced: number; // Einsätze, vor denen man stand
  foldedTo: number; // davon gefoldet
  badCalls: number; // Call, obwohl Gewinnchance deutlich unter den Pot-Odds
  badFolds: number; // Fold, obwohl Gewinnchance deutlich über den Pot-Odds
  sd: number; // 1 = Showdown erreicht
  win: number; // 1 = Hand mit Gewinn beendet
  net: number; // Ergebnis in Big Blinds
  chips?: number; // Ergebnis in Chips (fehlt bei älteren Datensätzen)
  evLost?: number; // geschätzter Verlust durch schlechte Calls und Folds in Big Blinds (fehlt bei älteren Datensätzen)
  missedValue?: number; // starke Hand nur gecheckt oder gecallt, wo ein Einsatz mehr gebracht hätte (fehlt bei älteren Datensätzen)
  pre?: PreRec; // erste Preflop-Entscheidung, falls bewertbar
}

/** Ein Trainingsziel: was gemessen wird, der aktuelle Wert als Text und ob das Ziel erreicht ist. */
export interface Goal {
  label: string;
  value: string;
  ok: boolean;
}

/** Handauswahl: deine ersten Preflop-Entscheidungen, verglichen mit der empfohlenen Range an dieser Stelle. */
export interface Selection {
  n: number; // bewertbare Entscheidungen
  played: number; // davon gespielt (Call oder Raise)
  outside: number; // gespielt, aber klar außerhalb der Empfehlung
  folded: number; // starke Hände (klar innerhalb der Empfehlung) weggeworfen
  openPlayed: number; // ohne Erhöhung vor dir gespielt
  limps: number; // davon nur mitgegangen statt erhöht
  recVpip: number; // empfohlener VPIP für deine Sitze
  byPos: { pos: string; n: number; played: number; rec: number; outside: number }[];
  loose: [string, number][]; // häufigste zu locker gespielte Starthände
  tight: [string, number][]; // häufigste zu Unrecht weggeworfene starke Starthände
}

/** Gespielt außerhalb der Empfehlung: Hand klar schwächer als die empfohlene Range (Spielraum 15 % bzw. 3 Punkte). */
const isOutside = (p: PreRec): boolean => p.act !== 'fold' && p.pct > p.rec * 1.15 + 0.03;
/** Starke Hand weggeworfen: Hand klar in der oberen Hälfte der empfohlenen Range. */
const isTightFold = (p: PreRec): boolean => p.act === 'fold' && p.pct <= p.rec * 0.5;
const POS_NAMES: Record<PreRec['pos'], string> = { early: 'Früh', middle: 'Mitte', late: 'Spät (Cutoff, Button)', blinds: 'Blinds' };

function top(list: string[], k: number): [string, number][] {
  const m = new Map<string, number>();
  for (const x of list) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, k);
}

/**
 * Wertet die Handauswahl aus. Der empfohlene VPIP ist die Summe der empfohlenen Ranges geteilt durch alle Hände mit neuer Aufzeichnung:
 * Hände ohne bewertbare Entscheidung (z. B. Check im Big Blind) zählen dort als nicht gespielt.
 */
export function selection(recs: HandRec[]): Selection | null {
  const ps = recs.flatMap((r) => (r.pre ? [r.pre] : []));
  if (!ps.length) return null;
  const reviewed = recs.filter((r) => r.evLost !== undefined).length || ps.length;
  const played = ps.filter((p) => p.act !== 'fold');
  const open = played.filter((p) => p.open);
  const byPos = (['early', 'middle', 'late', 'blinds'] as const)
    .map((pos) => {
      const q = ps.filter((p) => p.pos === pos);
      return { pos: POS_NAMES[pos], n: q.length, played: q.filter((p) => p.act !== 'fold').length, rec: q.reduce((t, p) => t + Math.min(1, p.rec), 0), outside: q.filter(isOutside).length };
    })
    .filter((x) => x.n > 0);
  return {
    n: ps.length,
    played: played.length,
    outside: played.filter(isOutside).length,
    folded: ps.filter(isTightFold).length,
    openPlayed: open.length,
    limps: open.filter((p) => p.act === 'call').length,
    recVpip: ps.reduce((t, p) => t + Math.min(1, p.rec), 0) / reviewed,
    byPos,
    loose: top(played.filter(isOutside).map((p) => p.hand), 6),
    tight: top(ps.filter(isTightFold).map((p) => p.hand), 4),
  };
}

export interface Summary {
  hands: number;
  vpip: number;
  pfr: number;
  aggr: number | null; // (Bets + Raises) / Calls
  foldTo: number | null;
  showdown: number;
  winRate: number;
  bbPerHand: number;
  bb100: number; // Gewinnrate in Big Blinds pro 100 Hände
  bb100Err: number; // halbe Breite des 95-%-Intervalls der Gewinnrate (Zufallsschwankung)
  evLost100: number | null; // geschätzter Verlust durch Fehler in BB pro 100 Hände (null: keine Hände mit dieser Angabe)
  missedValue: number;
  reviewed: number; // Hände mit Fehleranalyse (ältere Datensätze haben keine)
  goals: Goal[]; // Trainingsziele für das Spiel gegen echte Gegner
  sel: Selection | null; // Handauswahl (null: noch keine Hände mit diesen Angaben)
  chips: number; // Bilanz: gewonnene minus verlorene Chips
  won: number; // Anzahl Hände im Plus
  lost: number; // Anzahl Hände im Minus
  best: number; // größter Gewinn in einer Hand
  worst: number; // größter Verlust in einer Hand
  badCalls: number;
  badFolds: number;
  vpipGrade: number; // 0 (sehr straff) bis 4 (sehr locker)
  aggrGrade: number; // 0 (sehr passiv) bis 4 (sehr aggressiv)
  name: string; // ein Name für den Spielertyp, z. B. „Fels“
  label: string;
  tips: string[];
}

/** Stufen für Spielweite (VPIP) und Aggression; die Grenzen trennen je fünf Grade. */
export const VPIP_GRADES = ['sehr straff', 'straff', 'ausgewogen', 'locker', 'sehr locker'];
export const AGGR_GRADES = ['sehr passiv', 'passiv', 'solide', 'aggressiv', 'sehr aggressiv'];
const VPIP_BOUNDS = [0.18, 0.28, 0.42, 0.55];
const AGGR_BOUNDS = [0.5, 0.9, 1.6, 2.6];
const grade = (x: number, bounds: number[]): number => bounds.filter((b) => x >= b).length;

/** Spielertyp je Zeile = Spielweite (sehr straff … sehr locker), je Spalte = Aggression (sehr passiv … sehr aggressiv). */
const NAMES: string[][] = [
  ['Eisberg', 'Mönch', 'Uhrmacher', 'Falke', 'Assassine'],
  ['Wächter', 'Fels', 'Stratege', 'Scharfschütze', 'Jäger'],
  ['Schatten', 'Beobachter', 'Allrounder', 'Hai', 'Haudegen'],
  ['Tourist', 'Mitläufer', 'Zocker', 'Draufgänger', 'Pirat'],
  ['Sammler', 'Stammgast', 'Hasardeur', 'Berserker', 'Maniac'],
];

export function loadStats(): HandRec[] {
  try {
    const a = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

export function addHand(rec: HandRec): void {
  try {
    const all = loadStats();
    all.push(rec);
    localStorage.setItem(KEY, JSON.stringify(all.slice(-MAX_HANDS)));
  } catch {
    /* Speicher gesperrt oder voll: das Spiel läuft trotzdem */
  }
}

export function clearStats(): boolean {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(LOG_KEY);
    localStorage.removeItem(TOUR_KEY);
    localStorage.removeItem(BOT_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Wählt Hände für die Auswertung: nach Modus („all“ nimmt alles, auch ältere Hände ohne Modus) und optional nur die letzten `last` Hände.
 * Die gespeicherten Daten bleiben unverändert.
 */
export function filterRecs(recs: HandRec[], mode: string, last: number): HandRec[] {
  const byMode = mode === 'cash' || mode === 'tournament' ? recs.filter((r) => r.mode === mode) : recs;
  return last > 0 ? byMode.slice(-last) : byMode;
}

/**
 * Trainingsziele: Werte, die gegen echte Gegner (Live oder online, kleine Limits) als solide gelten.
 * Gegen die Bots können auch andere Stile gewinnen; diese Ziele sollen Gewohnheiten fördern, die sich übertragen lassen.
 */
function goals(s: Summary): Goal[] {
  const pct = (x: number) => `${Math.round(x * 100)} %`;
  const per100 = (k: number) => (k / s.hands) * 100;
  const mv = s.reviewed ? (s.missedValue / s.reviewed) * 100 : 0; // nur Hände mit Fehleranalyse zählen
  const sel = s.sel;
  // VPIP-Ziel: aus deinen tatsächlichen Sitzen (Summe der empfohlenen Ranges), sonst der allgemeine Bereich 18–30 %.
  const lo = sel && sel.n >= 30 ? Math.max(0.1, sel.recVpip - 0.05) : 0.18;
  const hi = sel && sel.n >= 30 ? Math.min(0.5, sel.recVpip + 0.05) : 0.3;
  const vpipLabel = sel && sel.n >= 30 ? `Gespielte Hände (VPIP) ${pct(lo)}–${pct(hi)}, passend zu deinen Sitzen` : 'Gespielte Hände (VPIP) 18–30 %';
  const handGoals: Goal[] =
    sel && sel.played >= 10
      ? [
          { label: 'Höchstens 10 % deiner gespielten Hände außerhalb der Empfehlung', value: pct(sel.outside / sel.played), ok: sel.outside / sel.played <= 0.1 },
          ...(sel.openPlayed >= 5 ? [{ label: 'Ohne Erhöhung vor dir: erhöhen statt limpen (höchstens 10 % Limps)', value: pct(sel.limps / sel.openPlayed), ok: sel.limps / sel.openPlayed <= 0.1 }] : []),
        ]
      : [];
  return [
    { label: vpipLabel, value: pct(s.vpip), ok: s.vpip >= lo && s.vpip <= hi },
    ...handGoals,
    { label: 'Meist erhöhen statt mitgehen: PFR mindestens 70 % des VPIP', value: s.vpip > 0 ? pct(s.pfr / s.vpip) : '–', ok: s.vpip > 0 && s.pfr / s.vpip >= 0.7 },
    { label: 'Aggression mindestens 1,5', value: s.aggr === null ? '–' : s.aggr.toFixed(1).replace('.', ','), ok: s.aggr !== null ? s.aggr >= 1.5 : s.aggrGrade === 4 },
    { label: 'Höchstens 3 schlechte Calls pro 100 Hände', value: per100(s.badCalls).toFixed(1).replace('.', ','), ok: per100(s.badCalls) <= 3 },
    { label: 'Höchstens 3 verschenkte Value-Chancen pro 100 Hände', value: s.reviewed ? mv.toFixed(1).replace('.', ',') : '–', ok: s.reviewed > 0 && mv <= 3 },
  ];
}

export function summarize(recs: HandRec[]): Summary | null {
  const n = recs.length;
  if (n === 0) return null;
  const sum = (f: (r: HandRec) => number) => recs.reduce((s, r) => s + f(r), 0);
  const calls = sum((r) => r.calls);
  const faced = sum((r) => r.faced);
  const s: Summary = {
    hands: n,
    vpip: sum((r) => r.vpip) / n,
    pfr: sum((r) => r.pfr) / n,
    aggr: calls > 0 ? sum((r) => r.bets) / calls : null,
    foldTo: faced > 0 ? sum((r) => r.foldedTo) / faced : null,
    showdown: sum((r) => r.sd) / n,
    winRate: sum((r) => r.win) / n,
    bbPerHand: sum((r) => r.net) / n,
    bb100: (sum((r) => r.net) / n) * 100,
    bb100Err: 0,
    evLost100: null,
    missedValue: sum((r) => r.missedValue ?? 0),
    reviewed: recs.filter((r) => r.evLost !== undefined).length,
    goals: [],
    sel: selection(recs),
    // Chip-Bilanz nur aus Cash-Händen: Turnier-Chips sind kein Geld, das Turnier-Ergebnis steht in der Turnier-Bilanz.
    chips: sum((r) => (r.mode === 'tournament' ? 0 : (r.chips ?? 0))),
    won: recs.filter((r) => r.net > 0).length,
    lost: recs.filter((r) => r.net < 0).length,
    best: Math.max(0, ...recs.map((r) => (r.mode === 'tournament' ? 0 : (r.chips ?? 0)))),
    worst: Math.min(0, ...recs.map((r) => (r.mode === 'tournament' ? 0 : (r.chips ?? 0)))),
    badCalls: sum((r) => r.badCalls),
    badFolds: sum((r) => r.badFolds),
    vpipGrade: 0,
    aggrGrade: 0,
    name: '',
    label: '',
    tips: [],
  };
  // Gewinnrate mit Zufallsschwankung: Standardabweichung der Ergebnisse pro Hand, 95-%-Intervall.
  if (n >= 2) {
    const mean = s.bbPerHand;
    const sd = Math.sqrt(recs.reduce((t, r) => t + (r.net - mean) ** 2, 0) / (n - 1));
    s.bb100Err = ((1.96 * sd) / Math.sqrt(n)) * 100;
  }
  const withEv = recs.filter((r) => r.evLost !== undefined);
  if (withEv.length) s.evLost100 = (withEv.reduce((t, r) => t + (r.evLost ?? 0), 0) / withEv.length) * 100;
  if (n < 20) {
    s.label = 'Noch zu wenig Hände';
    s.tips.push('Ab etwa 20 Händen werden die Zahlen aussagekräftig.');
    return s;
  }
  const bets = sum((r) => r.bets);
  // Ohne einen einzigen Call lässt sich das Verhältnis nicht berechnen: wer setzt, gilt als sehr aggressiv, sonst als sehr passiv.
  s.vpipGrade = grade(s.vpip, VPIP_BOUNDS);
  s.aggrGrade = s.aggr !== null ? grade(s.aggr, AGGR_BOUNDS) : bets > 0 ? 4 : 0;
  s.label = `${VPIP_GRADES[s.vpipGrade]} · ${AGGR_GRADES[s.aggrGrade]}`;
  s.name = NAMES[s.vpipGrade][s.aggrGrade];
  if (s.vpipGrade >= 3) s.tips.push('Du spielst viele Hände. Schwache Starthände früh wegzuwerfen spart Chips.');
  if (s.vpipGrade === 0) s.tips.push('Du spielst sehr wenige Hände. In später Position darfst du mehr mitgehen.');
  if (s.vpip - s.pfr > 0.2) s.tips.push('Du gehst oft nur mit, statt zu erhöhen. Mit guten Händen öfter selbst erhöhen.');
  if (s.aggrGrade <= 1) s.tips.push('Du callst mehr, als du setzt. Aggressiveres Spiel setzt Gegner unter Druck.');
  if (s.foldTo !== null && s.foldTo > 0.6) s.tips.push('Du foldest oft gegen Einsätze. Gegner können dich leicht ausbluffen.');
  if (s.foldTo !== null && s.foldTo < 0.25) s.tips.push('Du foldest selten gegen Einsätze. Gegen große Einsätze mit schwachen Händen ruhig aussteigen.');
  if (s.badCalls > n * 0.1) s.tips.push(`${s.badCalls}× hast du gecallt, obwohl die Gewinnchance klar unter den Pot-Odds lag.`);
  if (s.badFolds > n * 0.1) s.tips.push(`${s.badFolds}× hast du gefoldet, obwohl die Gewinnchance klar über den Pot-Odds lag.`);
  // Gewinnt gegen die Bots, aber mit einem Stil, den echte Gegner bestrafen (viel mitgehen, selten erhöhen).
  if (s.bb100 > 10 && (s.aggrGrade <= 1 || s.badCalls > n * 0.1)) {
    s.tips.push('Du gewinnst gegen die Bots, vor allem durch viel Mitgehen. Echte Gegner bestrafen das: sie setzen gegen dich nur mit guten Händen. Für echtes Geld an den Trainingszielen arbeiten.');
  }
  s.goals = goals(s);
  if (s.tips.length === 0) s.tips.push('Keine auffälligen Schwächen. Weiter so.');
  return s;
}
