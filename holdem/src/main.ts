// Oberfläche: rendert den Spielzustand ins DOM und gibt dem Menschen die Buttons.
import { BUY_IN, Game, Player, START_STACK } from './game';
import { Action, ActCtx, MODELS, getModel, pickReplacement, pickStyles, setModel } from './bots';
import {
  AGGR_GRADES,
  HandRec,
  PreRec,
  Selection,
  VPIP_GRADES,
  addHand,
  addTournament,
  addBotHand,
  clearStats,
  loadBotStats,
  filterRecs,
  loadLog,
  loadStats,
  loadTournaments,
  saveLog,
  summarize,
  summarizeTournaments,
} from './stats';
import { RANKS, SUITS, SUIT_NAMES, bestHand, equity, handName, isRed, prePct, rankOf, suitOf } from './poker';
import { recommendRange } from './models/expert';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const fmt = (n: number): string => n.toLocaleString('de-DE');
const r5 = (n: number): number => Math.round(n / 5) * 5;

let game: Game;
type Mode = 'tournament' | 'cash';
const MODE_KEY = 'holdem.mode.v1';
let mode: Mode = 'tournament';
const SEATS_KEY = 'holdem.seats.v1';
let seats = 5; // Spieler am Tisch inklusive dir (4, 5 oder 6)
let runId = 0; // erhöht sich bei jedem neuen Spiel; alte Spielschleifen hören dann auf
let humanCtx: ActCtx | null = null;
let humanResolve: ((a: Action) => void) | null = null;
let nextResolve: (() => void) | null = null;
let raiseOpen = false;
let raiseTo = 0;
let eqOn = false;
let eqKey = '';
let eqVal: number | null = null;
let lastHand = -1;
// Schutz vor Doppel-Taps: Eingaben direkt nach dem Freischalten der Buttons oder dem Öffnen des Raise-Reglers zählen nicht.
const TAP_GUARD_MS = 450;
let armedAt = 0;
let raiseOpenedAt = 0;
const guarded = (since: number): boolean => performance.now() - since < TAP_GUARD_MS;
const seen = new Set<string>();
let rec: HandRec = newRec();
let pending: (() => void) | null = null; // speichert die laufende Hand, falls sie abgebrochen wird

function newRec(): HandRec {
  return { vpip: 0, pfr: 0, bets: 0, calls: 0, faced: 0, foldedTo: 0, badCalls: 0, badFolds: 0, sd: 0, win: 0, net: 0, evLost: 0, missedValue: 0 };
}

/** Fehleranalyse der laufenden Hand: je ein Satz pro auffälliger Entscheidung, gezeigt nach dem Ende der Hand. */
let review: string[] = [];
let reviewOn = true;
const STREET_NAMES = ['Preflop', 'Flop', 'Turn', 'River'];
const pc = (x: number): string => `${Math.round(x * 100)} %`;
const bbText = (x: number): string => x.toFixed(1).replace('.', ',');

let preDone = false; // erste Preflop-Entscheidung dieser Hand schon festgehalten
const POS_TEXT = { early: 'früher Position', middle: 'mittlerer Position', late: 'später Position', blinds: 'den Blinds' };

/** Name der Starthand-Klasse, z. B. „AJo“, „98s“, „TT“. */
function handClass(hole: number[]): string {
  const R = '23456789TJQKA';
  const [h, l] = [rankOf(hole[0]), rankOf(hole[1])].sort((x, y) => y - x);
  return R[h] + R[l] + (h === l ? '' : suitOf(hole[0]) === suitOf(hole[1]) ? 's' : 'o');
}

/** Erste Preflop-Entscheidung: Starthand, Position und empfohlene Range an dieser Stelle (für die Handauswahl). */
function recordPre(c: ActCtx, a: Action): void {
  preDone = true;
  const recR = recommendRange(c);
  if (recR === null || a.type === 'check') return;
  const pos: PreRec['pos'] = c.bet > 0 ? 'blinds' : c.behind <= 2 ? 'late' : c.behind === 3 ? 'middle' : 'early';
  const p: PreRec = {
    hand: handClass(c.hole),
    pct: prePct(c.hole),
    rec: Math.min(1, recR),
    pos,
    act: a.type === 'raise' ? 'raise' : a.type === 'call' ? 'call' : 'fold',
    open: !(c.foePre ?? []).some((x) => x >= 2) && c.currentBet <= c.bb,
  };
  rec.pre = p;
  const where = `${p.hand} aus ${POS_TEXT[pos]}`;
  if (p.act !== 'fold' && p.pct > p.rec * 1.15 + 0.03) {
    review.push(`Preflop: ${where} gespielt. Empfohlen ${p.open ? ((c.foePre ?? []).includes(1) ? 'gegen Limper (zum Erhöhen)' : 'zum Eröffnen') : 'gegen diese Erhöhung'} sind dort die besten ${pc(p.rec)}, ${p.hand} liegt bei ${pc(p.pct)}.`);
  } else if (p.act === 'fold' && p.pct <= p.rec * 0.5) {
    review.push(`Preflop: ${where} weggeworfen, obwohl sie zu den besten ${pc(p.pct)} gehört (empfohlen: ${pc(p.rec)}).`);
  } else if (p.act === 'call' && p.open && c.toCall > 0 && c.bet === 0) {
    review.push(`Preflop: ${where} nur mitgegangen (Limp). Ohne Erhöhung vor dir besser selbst erhöhen oder folden.`);
  }
}

/**
 * Hält fest, was der Mensch in dieser Hand getan hat, und bewertet die Entscheidung.
 * Die Gewinnchance wird gegen die vermutete Range der Gegner geschätzt (wer gesetzt hat, hat meist bessere Hände).
 * Der Erwartungswert eines Calls ist grob: Gewinnchance × Pot nach dem Call minus Preis, ohne spätere Einsätze.
 */
function record(c: ActCtx, a: Action): void {
  if (c.street === 0 && !preDone) recordPre(c, a);
  if (a.type === 'raise') {
    rec.bets++;
    if (c.street === 0) rec.pfr = rec.vpip = 1;
  } else if (a.type === 'call') {
    rec.calls++;
    if (c.street === 0) rec.vpip = 1;
  }
  if (c.toCall > 0) {
    rec.faced++;
    if (a.type === 'fold') rec.foldedTo++;
  }
  if (a.type === 'raise' && c.toCall <= 0) return;
  const facing = c.toCall > 0;
  // Preflop ohne offenen Einsatz (Check im Big Blind) gibt es nichts zu bewerten.
  if (!facing && c.street === 0) return;
  const nOpp = Math.max(1, c.nOpp);
  const eq = equity(c.hole, c.board, nOpp, 400, c.foeLevels);
  const eq1 = Math.pow(eq, 1 / nOpp); // Chance gegen einen einzelnen Gegner
  const st = STREET_NAMES[c.street];
  const bb = c.bb;
  if (facing && a.type !== 'raise') {
    const odds = c.toCall / (c.pot + c.toCall);
    const ev = (eq * (c.pot + c.toCall) - c.toCall) / bb; // Call gegen Fold (Fold = 0)
    if (a.type === 'call' && eq < odds - 0.05) {
      rec.badCalls++;
      rec.evLost! += -ev;
      review.push(`${st}: Call ${fmt(c.toCall)} mit ${pc(eq)} Gewinnchance, nötig wären ${pc(odds)}. Etwa −${bbText(-ev)} BB.`);
    }
    if (a.type === 'fold' && eq > odds + 0.1) {
      rec.badFolds++;
      rec.evLost! += ev;
      review.push(`${st}: Fold mit ${pc(eq)} Gewinnchance, nötig waren nur ${pc(odds)}. Etwa ${bbText(ev)} BB verschenkt.`);
    }
  }
  // Verschenkter Value: sehr starke Hand nach dem Flop nur gecheckt oder gecallt, obwohl ein Einsatz oder Raise möglich war.
  // Auf Flop und Turn ist eine Falle manchmal richtig, deshalb dort erst ab einer noch höheren Gewinnchance.
  const strong = eq1 >= (c.street === 3 ? 0.8 : 0.88);
  if (c.street > 0 && c.canRaise && strong && (a.type === 'check' || a.type === 'call')) {
    rec.missedValue!++;
    review.push(
      `${st}: Mit ${pc(eq1)} Gewinnchance nur ${a.type === 'check' ? 'gecheckt' : 'gecallt'}. ${a.type === 'check' ? 'Ein Einsatz' : 'Ein Raise'} hätte vermutlich mehr gebracht.`,
    );
  }
}

// ---------- Bausteine ----------

function cardHTML(c: number, key: string, size: string): string {
  const k = 'u' + key;
  const fresh = !seen.has(k);
  seen.add(k);
  const s = suitOf(c);
  const r = RANKS[rankOf(c)];
  const hi = game.handOver && game.winCards.size ? (game.winCards.has(c) ? ' hi' : ' dim') : '';
  return `<div class="card ${size}${isRed(c) ? ' red' : ''}${fresh ? ' deal' : ''}${hi}" role="img" aria-label="${r} ${SUIT_NAMES[s]}"><b class="rk">${r}</b><i class="st">${SUITS[s]}</i><i class="big">${SUITS[s]}</i></div>`;
}

function backHTML(key: string, size: string): string {
  const k = 'd' + key;
  const fresh = !seen.has(k);
  seen.add(k);
  return `<div class="card back ${size}${fresh ? ' deal' : ''}" aria-hidden="true"></div>`;
}

const DENOMS = [1000, 500, 100, 25, 5];

function chipsHTML(amount: number): string {
  if (amount <= 0) return '';
  let rest = amount;
  const cols: string[] = [];
  for (const d of DENOMS) {
    const n = Math.min(5, Math.floor(rest / d));
    rest -= Math.floor(rest / d) * d;
    if (n <= 0) continue;
    let chips = '';
    for (let i = 0; i < n; i++) chips += `<i class="chip c${d}" style="bottom:${i * 4}px"></i>`;
    cols.push(`<span class="col" style="height:${11 + (n - 1) * 4 + 2}px">${chips}</span>`);
  }
  return `<span class="chips" aria-hidden="true">${cols.join('')}</span>`;
}

function seatHTML(p: Player): string {
  const g = game;
  const turn = g.toAct === p.id && !g.handOver && !g.over;
  const cls = ['seat', p.folded && !p.out ? 'folded' : '', p.out ? 'out' : '', turn ? 'turn' : '', p.won > 0 ? 'winner' : '']
    .filter(Boolean)
    .join(' ');
  let cards = '';
  if (!p.out && !p.folded) {
    cards = p.hole
      .map((c, i) => (p.shown ? cardHTML(c, `p${p.id}h${i}`, 'sm') : backHTML(`p${p.id}h${i}`, 'sm')))
      .join('');
  }
  const tag = p.out ? 'raus' : turn ? '…' : p.won > 0 ? `+${fmt(p.won)}` : p.tag;
  const dealer = g.handNo > 0 && g.dealer === p.id ? '<b class="dbtn" title="Dealer">D</b>' : '';
  return `<div class="${cls}"><div class="nm"><span>${p.name}</span>${dealer}</div><div class="ds">${p.style?.desc ?? ''}</div><div class="stk">${fmt(p.stack)}</div><div class="cards">${cards}</div><div class="tg">${tag}</div><div class="hl">${p.shown && !p.folded ? p.handLabel : ''}</div><div class="bt">${chipsHTML(p.bet)}${p.bet > 0 ? `<span>${fmt(p.bet)}</span>` : ''}</div></div>`;
}

function renderMe(): void {
  const g = game;
  const p = g.players[0];
  const turn = g.toAct === 0 && !g.handOver && !g.over;
  const el = $('me');
  el.className = ['me', p.folded && !p.out ? 'folded' : '', turn ? 'turn' : '', p.won > 0 ? 'winner' : ''].filter(Boolean).join(' ');
  const cards = p.out ? '' : p.hole.map((c, i) => cardHTML(c, `p0h${i}`, 'lg')).join('');
  let label = '';
  if (!p.out && !p.folded) {
    if (g.handOver && p.handLabel) label = p.handLabel;
    else if (!g.handOver && g.board.length >= 3) label = handName(bestHand(p.hole.concat(g.board)));
  }
  const live = !p.out && !p.folded && !g.handOver && p.hole.length === 2;
  const c = humanCtx;
  const odds = c && c.toCall > 0 ? ` · Pot-Odds ${Math.round((c.toCall / (c.pot + c.toCall)) * 100)} %` : '';
  const eq = eqOn && live ? (eqVal === null ? 'Gewinnchance …' : `Gewinnchance ${Math.round(eqVal * 100)} %`) + odds : '';
  const tag = p.won > 0 ? `+${fmt(p.won)}` : p.tag;
  const dealer = g.handNo > 0 && g.dealer === 0 ? '<b class="dbtn" title="Dealer">D</b>' : '';
  el.innerHTML = `<div class="cards">${cards}</div><div class="me-info"><div class="nm"><span>Du</span>${dealer}</div><div class="stk">${fmt(p.stack)}</div><div class="tg">${tag}</div><div class="bt">${chipsHTML(p.bet)}${p.bet > 0 ? `<span>${fmt(p.bet)}</span>` : ''}</div><div class="hl">${label}</div><div class="eq">${eq}</div></div>`;
}

function streetLabel(): string {
  const g = game;
  if (g.handOver) return g.showdownDone ? 'Showdown' : 'Hand beendet';
  return { idle: '', preflop: 'Preflop', flop: 'Flop', turn: 'Turn', river: 'River', showdown: 'Showdown' }[g.street];
}

// ---------- Dock ----------

function presetTo(c: ActCtx, frac: number): number {
  return Math.max(c.minRaiseTo, Math.min(c.maxTo, r5(c.currentBet + frac * (c.pot + c.toCall))));
}

function renderDock(): void {
  const g = game;
  const me = g.players[0];
  const acts = $('acts');
  const nextRow = $('nextRow');
  const panel = $('raisePanel');
  const status = $('dockStatus');
  const bFold = $<HTMLButtonElement>('bFold');
  const bCall = $<HTMLButtonElement>('bCall');
  const bRaise = $<HTMLButtonElement>('bRaise');

  const rv = $('review');
  rv.hidden = true;
  if (g.over) {
    acts.hidden = true;
    nextRow.hidden = true;
    panel.hidden = true;
    status.textContent = '';
    return;
  }
  if (g.handOver) {
    acts.hidden = true;
    panel.hidden = true;
    nextRow.hidden = false;
    nextRow.classList.toggle('cash', g.mode === 'cash');
    $('bLeave').hidden = g.mode !== 'cash';
    status.textContent = `Hand ${g.handNo} beendet`;
    // Fehleranalyse dieser Hand (nur wenn du entschieden hast und etwas auffiel).
    if (reviewOn && review.length) {
      rv.hidden = false;
      const lost = rec.evLost ?? 0;
      rv.innerHTML =
        `<b>Analyse dieser Hand</b><ul>${review.map((t) => `<li>${t}</li>`).join('')}</ul>` +
        (lost > 0.05 ? `<small>Geschätzter Verlust durch Fehler: −${bbText(lost)} BB (grob, ohne spätere Einsätze).</small>` : '');
    }
    return;
  }
  acts.hidden = false;
  nextRow.hidden = true;

  const c = humanCtx;
  if (!c) {
    panel.hidden = true;
    bFold.disabled = true;
    bCall.disabled = true;
    bRaise.disabled = true;
    bFold.textContent = 'Fold';
    bCall.textContent = 'Call';
    bRaise.textContent = 'Raise';
    if (me.folded) status.textContent = 'Du hast gefoldet. Die Hand läuft weiter …';
    else if (g.toAct > 0) status.textContent = `${g.players[g.toAct].name} überlegt …`;
    else status.textContent = '';
    return;
  }

  status.textContent = `Du bist dran · ${c.canCheck ? 'kein Einsatz offen' : 'zu zahlen ' + fmt(c.toCall)} · Pot ${fmt(c.pot)}`;
  bFold.disabled = c.canCheck;
  bFold.textContent = 'Fold';
  bCall.disabled = false;
  bCall.textContent = c.canCheck ? 'Check' : c.toCall >= c.stack ? `All-in ${fmt(c.stack)}` : `Call ${fmt(c.toCall)}`;

  const single = c.minRaiseTo >= c.maxTo; // nur All-in als Erhöhung möglich
  const verb = c.currentBet === 0 ? 'Bet' : 'Raise';
  bRaise.disabled = !c.canRaise;
  panel.hidden = !(raiseOpen && c.canRaise && !single);
  if (!c.canRaise) bRaise.textContent = verb;
  else if (single) bRaise.textContent = `All-in ${fmt(c.maxTo)}`;
  else if (raiseOpen) bRaise.textContent = raiseTo >= c.maxTo ? `All-in ${fmt(c.maxTo)}` : `${verb} auf ${fmt(raiseTo)}`;
  else bRaise.textContent = verb;

  if (!panel.hidden) {
    const slider = $<HTMLInputElement>('slider');
    slider.min = String(c.minRaiseTo);
    slider.max = String(c.maxTo);
    slider.step = '5';
    slider.value = String(raiseTo);
    $('raiseOut').textContent = fmt(raiseTo);
  }
}

function act(a: Action): void {
  if (!humanResolve || guarded(armedAt)) return;
  const r = humanResolve;
  if (humanCtx) record(humanCtx, a);
  humanResolve = null;
  humanCtx = null;
  raiseOpen = false;
  r(a);
  render();
}

function askHuman(ctx: ActCtx): Promise<Action> {
  humanCtx = ctx;
  raiseOpen = false;
  armedAt = performance.now();
  return new Promise((res) => {
    humanResolve = res;
    render();
  });
}

// ---------- Gewinnchance (Monte-Carlo) ----------

function maybeEquity(): void {
  if (!eqOn) return;
  const g = game;
  const me = g.players[0];
  if (me.out || me.folded || me.hole.length < 2 || g.handOver) return;
  const nOpp = g.players.filter((p) => p.id !== 0 && !p.out && !p.folded).length;
  if (nOpp === 0) return;
  const key = `${me.hole.join()}|${g.board.join()}|${nOpp}`;
  if (key === eqKey) return;
  eqKey = key;
  eqVal = null;
  setTimeout(() => {
    if (key !== eqKey) return;
    eqVal = equity(me.hole, g.board, nOpp, 2500);
    render();
  }, 30);
}

// ---------- Rendern ----------

function render(): void {
  const g = game;
  if (g.handNo !== lastHand) {
    seen.clear();
    lastHand = g.handNo;
    eqKey = '';
    eqVal = null;
  }
  $('blinds').textContent = `Blinds ${g.sb}/${g.bb}`;
  const me = g.players[0];
  const balance = me.stack + me.total - me.buyins * START_STACK;
  $('handno').textContent =
    g.handNo === 0
      ? 'Gleich geht’s los'
      : g.mode === 'cash'
        ? `Cash · Hand ${g.handNo} · Bilanz ${balance > 0 ? '+' : ''}${fmt(balance)}`
        : `Hand ${g.handNo}`;
  $('street').textContent = streetLabel();

  let board = '';
  for (let i = 0; i < 5; i++) board += g.board[i] !== undefined ? cardHTML(g.board[i], `b${i}`, 'md') : '<div class="slot"></div>';
  $('board').innerHTML = board;

  const collected = g.players.reduce((s, p) => s + p.total - p.bet, 0);
  $('pot').innerHTML = `${chipsHTML(collected)}<span class="amt">Pot ${fmt(g.pot)}</span>`;
  $('msg').textContent = g.message;

  $('opps').className = g.players.length >= 6 ? 'opps n5' : g.players.length === 5 ? 'opps n4' : 'opps';
  $('opps').innerHTML = g.players.slice(1).map(seatHTML).join('');
  renderMe();
  renderDock();

  const over = $('over');
  over.hidden = !g.over;
  if (g.over) {
    if (g.over === 'leave') {
      const extra = me.buyins > 1 ? `, ${me.buyins - 1}× nachgekauft` : '';
      $('overTitle').textContent = `Bilanz ${balance > 0 ? '+' : ''}${fmt(balance)} Chips`;
      $('overSub').textContent = `Tisch verlassen nach ${g.handNo} Händen${extra}.`;
    } else {
      const pool = g.players.length * BUY_IN;
      $('overTitle').textContent = g.over === 'win' ? `Du gewinnst den Pot: +${fmt(pool - BUY_IN)}` : `Ausgeschieden: −${fmt(BUY_IN)}`;
      $('overSub').textContent =
        (g.over === 'win' ? `Alle ${g.players.length - 1} Bots sind raus, nach ${g.handNo} Händen.` : `Ausgeschieden nach ${g.handNo} Händen.`) +
        ` Preispool ${fmt(pool)} (${g.players.length} × ${fmt(BUY_IN)}), der Sieger bekommt alles.`;
    }
  }
  maybeEquity();
}

// ---------- Ablauf ----------

// Tempo: Faktor für alle Wartezeiten im Spiel (Denkpausen der Bots, Austeilen, Showdown).
const TEMPO_KEY = 'holdem.tempo.v1';
const TEMPOS: Record<string, number> = { slow: 1.5, normal: 1, fast: 0.5 };
let tempo = 'normal';

function speed(): number {
  const me = game.players[0];
  const base = (me.folded || me.out) && !game.handOver ? 0.25 : 1;
  return base * TEMPOS[tempo];
}

function waitNext(): Promise<void> {
  armedAt = performance.now();
  return new Promise((res) => {
    nextResolve = res;
  });
}

async function run(): Promise<void> {
  pending?.(); // laufende Hand des alten Spiels noch festhalten
  pending = null;
  const id = ++runId;
  const g = new Game(
    {
      update: () => id === runId && render(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms * speed())),
      askHuman: (c) => (id === runId ? askHuman(c) : new Promise<Action>(() => {})),
      newPlayer: pickReplacement,
    },
    pickStyles(seats - 1),
    mode,
  );
  game = g;
  humanCtx = null;
  humanResolve = null;
  nextResolve = null;
  raiseOpen = false;
  render();
  await new Promise((r) => setTimeout(r, 500));
  while (!g.over && id === runId) {
    rec = newRec();
    rec.mode = g.mode;
    review = [];
    preDone = false;
    const before = g.players[0].stack;
    const buyinsBefore = g.players[0].buyins;
    const mine = rec;
    let saved = false;
    const save = (): void => {
      if (saved) return;
      saved = true;
      const me = g.players[0];
      mine.chips = me.stack - before - (me.buyins - buyinsBefore) * START_STACK; // ein Rebuy ist kein Gewinn
      mine.net = mine.chips / g.bb;
      mine.win = mine.chips > 0 ? 1 : 0;
      mine.sd = g.showdownDone && !me.folded ? 1 : 0;
      addHand(mine);
      saveLog(g.history);
    };
    // Wird die Hand abgebrochen (neues Spiel, Tab geschlossen), zählt sie trotzdem mit dem bisherigen Ergebnis.
    pending = save;
    await g.playHand();
    pending = null;
    // Bot-Bilanz: Ergebnis der Hand (Pots minus Einsatz, ein Rebuy zählt nicht).
    addBotHand(Object.fromEntries(g.players.map((p) => [p.human ? playerName : p.name, p.net])), playerName);
    if (id !== runId) {
      save();
      return;
    }
    save();
    if (!$('stats').hidden) showStats(); // offene Statistik sofort aktualisieren
    if (g.over === 'win' || g.over === 'lose') {
      // Winner takes all: der Sieger bekommt den ganzen Preispool, alle anderen verlieren ihren Buy-in.
      const pool = g.players.length * BUY_IN;
      addTournament({ won: g.over === 'win' ? 1 : 0, players: g.players.length, net: g.over === 'win' ? pool - BUY_IN : -BUY_IN, hands: g.handNo });
    }
    render();
    if (g.over) break;
    await waitNext();
  }
}

// ---------- Eingaben ----------

$('bFold').addEventListener('click', () => act({ type: 'fold' }));
$('bCall').addEventListener('click', () => act(humanCtx?.canCheck ? { type: 'check' } : { type: 'call' }));
$('bRaise').addEventListener('click', () => {
  const c = humanCtx;
  if (!c || !c.canRaise) return;
  if (c.minRaiseTo >= c.maxTo) return act({ type: 'raise', to: c.maxTo });
  if (!raiseOpen) {
    raiseOpen = true;
    raiseOpenedAt = performance.now();
    raiseTo = presetTo(c, 0.5);
    render();
    return;
  }
  if (guarded(raiseOpenedAt)) return;
  act({ type: 'raise', to: raiseTo });
});
$('slider').addEventListener('input', (e) => {
  raiseTo = Number((e.target as HTMLInputElement).value);
  renderDock();
});
$('bClose').addEventListener('click', () => {
  raiseOpen = false;
  renderDock();
});
$('minus').addEventListener('click', () => {
  const c = humanCtx;
  if (!c) return;
  raiseTo = Math.max(c.minRaiseTo, raiseTo - game.bb);
  renderDock();
});
$('plus').addEventListener('click', () => {
  const c = humanCtx;
  if (!c) return;
  raiseTo = Math.min(c.maxTo, raiseTo + game.bb);
  renderDock();
});
$('presets').addEventListener('click', (e) => {
  const c = humanCtx;
  const b = (e.target as HTMLElement).closest('button');
  if (!c || !b) return;
  const p = b.dataset.p;
  raiseTo = p === 'min' ? c.minRaiseTo : p === 'max' ? c.maxTo : presetTo(c, Number(p));
  renderDock();
});
$('bNext').addEventListener('click', () => {
  if (guarded(armedAt)) return;
  const r = nextResolve;
  nextResolve = null;
  r?.();
});
/** Handauswahl in der Statistik: je Position gespielt gegenüber empfohlen, dazu die häufigsten zu locker gespielten und zu Unrecht weggeworfenen Hände. */
function selectionHTML(sel: Selection | null): string {
  if (!sel) return '';
  const p = (k: number, n: number) => (n ? `${Math.round((k / n) * 100)} %` : '–');
  const list = (xs: [string, number][]) => xs.map(([h, k]) => `${h} ×${k}`).join(', ');
  return `<h3>Handauswahl</h3>
<table class="bots"><thead><tr><th>Position</th><th>Hände</th><th>Gespielt</th><th>Empfohlen</th><th>Außerhalb</th></tr></thead><tbody>
${sel.byPos.map((x) => `<tr><td>${x.pos}</td><td>${x.n}</td><td>${p(x.played, x.n)}</td><td>${p(x.rec, x.n)}</td><td class="${x.outside ? 'minus' : ''}">${x.outside}</td></tr>`).join('')}
</tbody></table>
${sel.loose.length ? `<p class="hint">Zu locker gespielt: ${list(sel.loose)}.</p>` : ''}
${sel.tight.length ? `<p class="hint">Starke Hände weggeworfen: ${list(sel.tight)}.</p>` : ''}
<p class="hint">Bewertet wird deine erste Entscheidung vor dem Flop (ohne Big Blind ohne Erhöhung und ohne kurzen Stack bis 15 BB). „Empfohlen“ ist der Anteil der Hände, den das Modell „Experte“ an diesen Stellen spielen würde: früh nur die besten 13–16 %, spät bis etwa 30–38 %, gegen eine Erhöhung je nach Range des Erhöhers. Daraus ergibt sich das VPIP-Ziel oben.</p>`;
}

/** Einordnung der Gewinnrate: lässt sie sich schon vom Zufall unterscheiden? */
function verdict(bb100: number, err: number, hands: number): string {
  if (hands < 20) return 'Noch zu wenig Hände für eine Aussage.';
  if (bb100 - err > 0) return 'Du liegst sicher im Plus, nicht nur durch Glück.';
  if (bb100 + err < 0) return 'Du liegst sicher im Minus, nicht nur durch Pech.';
  return 'Das Ergebnis lässt sich noch nicht von Glück oder Pech unterscheiden; dafür braucht es mehr Hände.';
}

function showStats(): void {
  const recs = loadStats();
  const all = summarize(recs); // alles, unabhängig vom Filter (für Vergleich und Gesamtbilanz)
  const fMode = $<HTMLSelectElement>('fMode').value;
  const fLast = Number($<HTMLSelectElement>('fLast').value);
  const s = summarize(filterRecs(recs, fMode, fLast));
  const filtered = fMode !== 'all' || fLast > 0;
  const dots = (g: number) => '●'.repeat(g + 1) + '○'.repeat(4 - g);
  const signed = (n: number) => (n > 0 ? '+' : '') + fmt(n);
  const pct = (x: number | null) => (x === null ? '–' : `${Math.round(x * 100)} %`);
  $('statsBody').innerHTML = s
    ? `${s.name ? `<p class="name">${s.name}</p>` : ''}<p class="label">${s.label}</p>
<div class="grades"><span>Spielweite</span><span class="dots" title="${VPIP_GRADES[s.vpipGrade]}">${dots(s.vpipGrade)}</span><span>Aggression</span><span class="dots" title="${AGGR_GRADES[s.aggrGrade]}">${dots(s.aggrGrade)}</span></div>
${filtered && all ? `<p class="hint">Auswahl (${s.hands} Hände) gegenüber allen ${all.hands} Händen: VPIP ${pct(s.vpip)} / ${pct(all.vpip)}, PFR ${pct(s.pfr)} / ${pct(all.pfr)}, Aggression ${s.aggr === null ? '–' : s.aggr.toFixed(1)} / ${all.aggr === null ? '–' : all.aggr.toFixed(1)}. Cash-Bilanz aller Hände: ${signed(all.chips)} Chips.</p>` : ''}
<dl>
<dt>Hände</dt><dd>${s.hands}</dd>
<dt>Gespielt (VPIP)</dt><dd>${pct(s.vpip)} <small>±${Math.round(1.96 * Math.sqrt((s.vpip * (1 - s.vpip)) / s.hands) * 100)}</small></dd>
<dt>Preflop erhöht (PFR)</dt><dd>${pct(s.pfr)}</dd>
<dt>Aggression</dt><dd>${s.aggr === null ? '–' : s.aggr.toFixed(1)}</dd>
<dt>Fold gegen Einsatz</dt><dd>${pct(s.foldTo)}</dd>
<dt>Showdown</dt><dd>${pct(s.showdown)}</dd>
<dt>Hände gewonnen</dt><dd>${pct(s.winRate)}</dd>
${fMode === 'tournament' ? '' : `<dt>Cash-Bilanz</dt><dd class="${s.chips >= 0 ? 'plus' : 'minus'}">${signed(s.chips)} Chips</dd>`}
<dt>Hände im Plus / Minus</dt><dd>${s.won} / ${s.lost}</dd>
${fMode === 'tournament' ? '' : `<dt>Größter Gewinn / Verlust</dt><dd>${signed(s.best)} / ${signed(s.worst)}</dd>`}
<dt>Ø pro Hand</dt><dd>${s.bbPerHand >= 0 ? '+' : ''}${s.bbPerHand.toFixed(2)} BB</dd>
<dt>Gewinnrate</dt><dd class="${s.bb100 >= 0 ? 'plus' : 'minus'}">${s.bb100 >= 0 ? '+' : '−'}${Math.round(Math.abs(s.bb100))} <small>± ${Math.round(s.bb100Err)}</small> BB/100</dd>
${s.evLost100 !== null ? `<dt>Verlust durch Fehler</dt><dd>${s.evLost100 > 0.05 ? '−' : ''}${bbText(s.evLost100)} BB/100</dd>` : ''}
</dl>
<p class="hint">BB = Big Blind, der größere Pflichteinsatz. „Ø pro Hand“ ist dein durchschnittlicher Gewinn (+) oder Verlust (−) pro Hand, gemessen in Big Blinds. So bleibt der Wert vergleichbar, auch wenn die Blinds steigen.</p>
<p class="hint">Gewinnrate: BB pro 100 Hände mit 95-%-Intervall. ${verdict(s.bb100, s.bb100Err, s.hands)} Gute Spieler gewinnen gegen echte Gegner an kleinen Limits etwa 5–15 BB/100.${s.evLost100 !== null ? ' „Verlust durch Fehler“ schätzt, was schlechte Calls und Folds gekostet haben (grob, ohne spätere Einsätze).' : ''}</p>
<ul>${s.tips.map((t) => `<li>${t}</li>`).join('')}</ul>
${s.hands >= 20 ? `<h3>Trainingsziele für echte Gegner</h3>
<ul class="goals">${s.goals.map((x) => `<li class="${x.ok ? 'ok' : 'no'}"><span>${x.ok ? '✓' : '✗'}</span> ${x.label}: <b>${x.value}</b></li>`).join('')}</ul>
<p class="hint">Gegen die Bots gewinnen auch andere Stile. Diese Werte gelten gegen echte Gegner als solide; wer sie erreicht, übt Gewohnheiten, die sich übertragen lassen.</p>` : ''}
${selectionHTML(s.sel)}`
    : all
      ? '<p>Keine Hände für diese Auswahl. Ältere Hände ohne Modus erscheinen nur unter „Alle“.</p>'
      : '<p>Noch keine Daten. Spiel ein paar Hände.</p>';
  const t = summarizeTournaments(loadTournaments());
  if (t) {
    const total = t.net + (all?.chips ?? 0);
    $('statsBody').insertAdjacentHTML(
      'beforeend',
      `<h3>Turniere (Buy-in ${fmt(BUY_IN)}, Winner takes all)</h3>
<dl>
<dt>Gespielt / Siege</dt><dd>${t.played} / ${t.wins} (${Math.round((t.wins / t.played) * 100)} %)</dd>
<dt>Turnier-Bilanz</dt><dd class="${t.net >= 0 ? 'plus' : 'minus'}">${signed(t.net)}</dd>
<dt>Bester Turniergewinn</dt><dd>${signed(t.best)}</dd>
<dt>Gesamt (Turniere + Cash)</dt><dd class="${total >= 0 ? 'plus' : 'minus'}">${signed(total)}</dd>
</dl>`,
    );
  }
  const bots = Object.entries(loadBotStats()).sort((a, b) => b[1].won - b[1].lost - (a[1].won - a[1].lost));
  if (bots.length) {
    const tot = bots.filter(([, r]) => !r.human).reduce((x, [, r]) => ({ w: x.w + r.potsWon, l: x.l + r.potsLost, won: x.won + r.won, lost: x.lost + r.lost }), { w: 0, l: 0, won: 0, lost: 0 });
    const esc = (x: string) => x.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const row = (n: string, human: boolean, w: number, l: number, won: number, lost: number, best: string) =>
      `<tr><td>${human ? `<b>${esc(n)}</b>` : esc(n)}</td><td>${w}/${l}</td><td class="plus">+${fmt(won)}</td><td class="minus">−${fmt(lost)}</td><td class="${won - lost >= 0 ? 'plus' : 'minus'}">${signed(won - lost)}</td><td>${best}</td></tr>`;
    $('statsBody').insertAdjacentHTML(
      'beforeend',
      `<h3>Pot-Gewinne und -Verluste: du und die Bots</h3>
<table class="bots"><thead><tr><th>Spieler</th><th>Pots +/−</th><th>Gewonnen</th><th>Verloren</th><th>Bilanz</th><th>Bester Pot</th></tr></thead><tbody>
${bots.map(([n, r]) => row(n, !!r.human, r.potsWon, r.potsLost, r.won, r.lost, '+' + fmt(r.best))).join('')}
${row('Alle Bots', false, tot.w, tot.l, tot.won, tot.lost, '')}
</tbody></table>
<p class="hint">Pro Hand: erhaltene Pots minus eigener Einsatz. „Pots +/−“ zählt Hände im Plus bzw. Minus. Gilt für Cash und Turnier zusammen.</p>`,
    );
  }
  $<HTMLButtonElement>('bClear').disabled = !all && !t && !bots.length;
  $('stats').hidden = false;
}
const MODEL_KEY = 'holdem.model.v1';

function initMode(): void {
  try {
    mode = localStorage.getItem(MODE_KEY) === 'cash' ? 'cash' : 'tournament';
  } catch {
    /* Speicher gesperrt: Turnier */
  }
  const sel = $<HTMLSelectElement>('modeSel');
  sel.value = mode;
  sel.addEventListener('change', () => {
    const next = sel.value as Mode;
    const running = game && game.handNo > 0 && !game.over;
    if (running && !confirm('Neues Spiel im anderen Modus starten? Das laufende Spiel geht verloren.')) {
      sel.value = mode;
      return;
    }
    mode = next;
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* ignorieren */
    }
    $('stats').hidden = true;
    seen.clear();
    lastHand = -1;
    run();
  });
}
initMode();

// Dein Name in der Pot-Bilanz (im Spiel selbst heißt du „Du“); jeder Spieler am Gerät kann ihn ändern.
const NAME_KEY = 'holdem.name.v1';
let playerName = 'Spieler';

function initName(): void {
  try {
    playerName = localStorage.getItem(NAME_KEY) || playerName;
  } catch {
    /* Speicher gesperrt: Standardname */
  }
  const inp = $<HTMLInputElement>('nameInp');
  inp.value = playerName;
  inp.addEventListener('change', () => {
    playerName = inp.value.trim().slice(0, 20) || 'Spieler';
    inp.value = playerName;
    try {
      localStorage.setItem(NAME_KEY, playerName);
    } catch {
      /* ignorieren */
    }
  });
}

function initTempo(): void {
  try {
    const saved = localStorage.getItem(TEMPO_KEY) || '';
    if (saved in TEMPOS) tempo = saved;
  } catch {
    /* Speicher gesperrt: normales Tempo */
  }
  const sel = $<HTMLSelectElement>('tempoSel');
  sel.value = tempo;
  sel.addEventListener('change', () => {
    tempo = sel.value in TEMPOS ? sel.value : 'normal';
    try {
      localStorage.setItem(TEMPO_KEY, tempo);
    } catch {
      /* ignorieren */
    }
  });
}
// Hinweise (Fehleranalyse nach jeder Hand): Schalter in der Kopfzeile, wird gemerkt. Gezählt wird immer, auch wenn sie aus sind.
const REVIEW_KEY = 'holdem.review.v1';
function initReview(): void {
  try {
    reviewOn = localStorage.getItem(REVIEW_KEY) !== 'off';
  } catch {
    /* Speicher gesperrt: an */
  }
  const box = $<HTMLInputElement>('reviewToggle');
  box.checked = reviewOn;
  box.addEventListener('change', () => {
    reviewOn = box.checked;
    try {
      localStorage.setItem(REVIEW_KEY, reviewOn ? 'on' : 'off');
    } catch {
      /* ignorieren */
    }
    renderDock();
  });
}
initName();
initTempo();
initReview();

function initSeats(): void {
  try {
    const v = Number(localStorage.getItem(SEATS_KEY));
    seats = v === 4 || v === 6 ? v : 5;
  } catch {
    /* Speicher gesperrt: 5 Spieler */
  }
  const sel = $<HTMLSelectElement>('seatSel');
  sel.value = String(seats);
  sel.addEventListener('change', () => {
    const running = game && game.handNo > 0 && !game.over;
    if (running && !confirm('Neues Spiel mit anderer Tischgröße starten? Das laufende Spiel geht verloren.')) {
      sel.value = String(seats);
      return;
    }
    seats = [4, 6].includes(Number(sel.value)) ? Number(sel.value) : 5;
    try {
      localStorage.setItem(SEATS_KEY, String(seats));
    } catch {
      /* ignorieren */
    }
    $('stats').hidden = true;
    seen.clear();
    lastHand = -1;
    run();
  });
}
initSeats();

function initModel(): void {
  try {
    setModel(localStorage.getItem(MODEL_KEY) || '');
  } catch {
    /* Speicher gesperrt: Standardmodell */
  }
  const sel = $<HTMLSelectElement>('modelSel');
  sel.innerHTML = MODELS.map((m) => `<option value="${m.id}">${m.name}</option>`).join('');
  const show = () => {
    sel.value = getModel().id;
    $('modelDesc').textContent = getModel().desc;
  };
  sel.addEventListener('change', () => {
    setModel(sel.value);
    try {
      localStorage.setItem(MODEL_KEY, sel.value);
    } catch {
      /* ignorieren */
    }
    show();
  });
  show();
}
initModel();

function showLog(): void {
  const hs = game && game.history.length ? game.history : loadLog();
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  $('logBody').innerHTML = hs.length
    ? [...hs].reverse().map((h) => `<h3>Hand ${h.no}</h3><pre>${h.lines.map(esc).join('\n')}</pre>`).join('')
    : '<p>Noch keine Hände.</p>';
  $('log').hidden = false;
}
// Filter der Statistik: Auswahl wird gemerkt, die gespeicherten Hände bleiben unverändert.
const FILTER_KEY = 'holdem.filter.v1';
function initFilters(): void {
  const fMode = $<HTMLSelectElement>('fMode');
  const fLast = $<HTMLSelectElement>('fLast');
  try {
    const saved = JSON.parse(localStorage.getItem(FILTER_KEY) || '{}');
    if (['all', 'cash', 'tournament'].includes(saved.mode)) fMode.value = saved.mode;
    if (['0', '100', '200', '500', '1000'].includes(String(saved.last))) fLast.value = String(saved.last);
  } catch {
    /* Speicher gesperrt oder defekt: Standardauswahl */
  }
  const onChange = () => {
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify({ mode: fMode.value, last: fLast.value }));
    } catch {
      /* ignorieren */
    }
    showStats();
  };
  fMode.addEventListener('change', onChange);
  fLast.addEventListener('change', onChange);
}
initFilters();
$('bStats').addEventListener('click', showStats);
$('bLog').addEventListener('click', showLog);
$('bLogClose').addEventListener('click', () => ($('log').hidden = true));
$('bStatsClose').addEventListener('click', () => ($('stats').hidden = true));
$('bClear').addEventListener('click', () => {
  if (!confirm('Alle gespeicherten Statistiken löschen?')) return;
  if (clearStats()) showStats();
  else alert('Löschen nicht möglich: Der Browser-Speicher ist gesperrt.');
});
$('bLeave').addEventListener('click', () => {
  if (guarded(armedAt) || !nextResolve) return;
  const r = nextResolve;
  nextResolve = null;
  game.over = 'leave';
  render();
  r();
});
$('bNew').addEventListener('click', () => {
  seen.clear();
  lastHand = -1;
  run();
});
$<HTMLInputElement>('eqToggle').addEventListener('change', (e) => {
  eqOn = (e.target as HTMLInputElement).checked;
  eqKey = '';
  eqVal = null;
  render();
});

run();

// Tab schließen, neu laden oder in den Hintergrund: die laufende Hand nicht verlieren.
window.addEventListener('pagehide', () => pending?.());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') pending?.();
});
