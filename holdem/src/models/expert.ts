// Modell „Experte“: spielt Preflop nach Ranges statt nach einer Faustformel und rechnet danach gegen die vermutete Range jedes Gegners.
// - Preflop: Starthände nach einer simulierten Rangfolge der 169 Klassen (prePct), Eröffnungs-Ranges nach Position,
//   gegen eine Erhöhung je nach Range des Erhöhers: 3-Bet für Value, ab und zu als Bluff mit suited Händen, Call oder Fold.
// - Danach: Gewinnchance gegen die Preflop-Range und das Setzverhalten jedes Gegners (ctx.foeRanges, ctx.foeLevels),
//   Value-Bets, Semi-Bluffs mit Draws, wenige reine Bluffs, Pot-Kontrolle mit mittleren Händen.
// - Passt sich wie „Pro“ über das Gedächtnis dieses Spiels an (adapt): gegen Calling Stations dünner für Value, kaum Bluffs.
import { bestHand, equity, handCategory, prePct, rankOf, suitOf } from '../poker';
import { ActCtx, Action, BOT_ITERS, Style, adapt, clamp, clampRaise, position, potRaise } from '../botkit';
import { decidePro } from './pro';

const between = (a: number, b: number): number => a + Math.random() * (b - a);
const mix = (p: number): boolean => Math.random() < p;
const CHECK: Action = { type: 'check' };
const CALL: Action = { type: 'call' };
const FOLD: Action = { type: 'fold' };
const ALLIN = (ctx: ActCtx): Action => ({ type: 'raise', to: ctx.maxTo });

/** Eröffnungs-Range (Anteil der besten Starthände) nach der Zahl der Spieler, die noch nach mir handeln. */
function openRange(ctx: ActCtx): number {
  if (ctx.nOpp === 1) return 0.7; // heads-up: Small Blind / Button eröffnet sehr weit
  return [1, 0.38, 0.3, 0.21, 0.16, 0.13][Math.min(5, ctx.behind)];
}

/**
 * Empfohlene Preflop-Range für die erste Entscheidung einer Hand, nach derselben Logik wie dieses Modell (für die Handauswahl in der Statistik).
 * Anteil der besten Starthände, die man hier spielen sollte (ohne Erhöhung vor dir: erhöhen, sonst mitgehen oder erhöhen).
 * null: nicht bewertbar (Big Blind ohne Erhöhung, kurzer Stack mit Push-or-Fold).
 */
export function recommendRange(ctx: ActCtx): number | null {
  if (ctx.street !== 0 || ctx.canCheck) return null;
  if ((ctx.stack + ctx.bet) / ctx.bb <= 15) return null;
  const pre = ctx.foePre ?? [];
  const ranges = ctx.foeRanges ?? [];
  const maxPre = Math.max(0, ...pre);
  const limpers = pre.filter((x) => x === 1).length;
  if (maxPre <= 1 && ctx.currentBet <= ctx.bb) return limpers ? openRange(ctx) * 0.6 : openRange(ctx);
  const raiserRange = Math.min(1, ...ranges.filter((_, i) => pre[i] >= 2));
  if (maxPre >= 3) return Math.max(0.05, raiserRange * 0.9);
  let band = raiserRange * (ctx.bet === ctx.bb ? 0.95 : position(ctx) > 0.6 ? 0.8 : 0.6);
  if (limpers) band *= 0.8;
  return Math.max(band, 0.04);
}

function preflop(ctx: ActCtx, st: Style): Action {
  const a = adapt(ctx);
  const pct = prePct(ctx.hole);
  const pos = position(ctx);
  const stackBB = (ctx.stack + ctx.bet) / ctx.bb;
  const pre = ctx.foePre ?? [];
  const ranges = ctx.foeRanges ?? [];
  const maxPre = Math.max(0, ...pre);
  const limpers = pre.filter((x) => x === 1).length;
  const suited = suitOf(ctx.hole[0]) === suitOf(ctx.hole[1]);
  const tint = st.loose * 0.015; // Charakter: lockere Spieler etwas weiter
  const bluffy = clamp(st.bluff / 0.1, 0.6, 1.5) * Math.min(1.5, a.bluff);
  // Range des stärksten Erhöhers (kleinster Anteil), sonst alle Hände.
  const raiserRange = Math.min(1, ...ranges.filter((_, i) => pre[i] >= 2));

  // Kurzer Stack: schieben oder weg, wie „Pro“ nach Gewinnchance gegen Pot-Odds (im Turnier gemessen besser als eine feste Range).
  if (stackBB <= 12) return decidePro(ctx, st);

  if (maxPre <= 1 && ctx.currentBet <= ctx.bb) {
    // Noch keine Erhöhung: eröffnen, Limper isolieren, im Big Blind checken.
    if (ctx.canCheck) return ctx.canRaise && pct <= 0.1 + tint ? clampRaise(ctx, ctx.bb * (3 + limpers) * a.big) : CHECK;
    const open = (limpers ? openRange(ctx) * 0.6 : openRange(ctx)) + tint;
    if (pct <= open && ctx.canRaise) return clampRaise(ctx, ctx.bb * (between(2.3, 2.8) + limpers) * a.big);
    // Small Blind ohne Erhöhung: halben Blind ergänzen mit spielbaren Händen.
    if (ctx.toCall <= ctx.bb / 2 && pct <= 0.5) return mix(0.4) ? CALL : FOLD;
    return FOLD;
  }

  const cost = ctx.toCall / (ctx.stack + ctx.bet);
  if (maxPre >= 3) {
    // Gegen eine 3-Bet oder mehr: nur die Spitze weiterspielen.
    if (pct <= Math.max(0.02, raiserRange * 0.35)) return ctx.canRaise ? (stackBB > 60 ? clampRaise(ctx, ctx.currentBet * 2.3) : ALLIN(ctx)) : CALL;
    if (pct <= Math.max(0.05, raiserRange * 0.9) && cost <= 0.25) return CALL;
    return FOLD;
  }

  // Gegen eine einfache Erhöhung.
  const bb = ctx.bet === ctx.bb; // ich sitze im Big Blind und habe schon einen Blind drin
  const callers = pre.filter((x) => x === 1).length;
  const value3 = Math.max(0.025, raiserRange * 0.22);
  let band = raiserRange * (bb ? 0.95 : pos > 0.6 ? 0.8 : 0.6);
  if (callers) band *= 0.8; // schon Mitgeher dazwischen: enger
  band = Math.max(band, 0.04) + tint;
  const three = (): Action => clampRaise(ctx, ctx.currentBet * (pos > 0.6 ? 3 : 3.5) + callers * ctx.currentBet);
  if (pct <= value3 && ctx.canRaise) return cost > 0.35 ? ALLIN(ctx) : three();
  if (ctx.canRaise && suited && pos > 0.6 && pct > raiserRange * 0.8 && pct < raiserRange * 1.4 && mix(0.2 * bluffy)) return three(); // 3-Bet-Bluff
  if (pct <= band && cost <= 0.12) return CALL;
  return FOLD;
}

function postflop(ctx: ActCtx, st: Style): Action {
  const a = adapt(ctx);
  const eq = equity(ctx.hole, ctx.board, ctx.nOpp, BOT_ITERS.n, ctx.foeLevels, ctx.foeRanges);
  const eq1 = Math.pow(eq, 1 / ctx.nOpp);
  const pos = position(ctx);
  const heads = ctx.nOpp === 1;
  const last = ctx.behind === 0; // alle anderen haben schon gecheckt
  const bluffy = clamp(st.bluff / 0.1, 0.6, 1.5) * a.bluff;
  const cat = handCategory(bestHand(ctx.hole.concat(ctx.board)));
  const top = Math.max(...ctx.board.map(rankOf));
  const topPair = cat === 1 && ctx.hole.some((c) => rankOf(c) >= top && (ctx.board.some((b) => rankOf(b) === rankOf(c)) || rankOf(ctx.hole[0]) === rankOf(ctx.hole[1])));
  const made = cat >= 2 || topPair;
  const draw = !made && ctx.street < 3 && eq1 >= 0.3;

  if (ctx.toCall === 0) {
    if (!ctx.canRaise) return CHECK;
    if (eq1 > 0.88) {
      if (heads && ctx.street < 3 && mix(0.25)) return CHECK; // Falle
      return potRaise(ctx, between(0.6, 0.9) * a.big);
    }
    if (eq1 > 0.66 - a.thin) return mix(0.85) ? potRaise(ctx, between(0.5, 0.7) * a.big) : CHECK;
    if (eq1 > 0.5 && ctx.street === 1 && ctx.wasAggressor && heads && mix(0.5)) return potRaise(ctx, 0.33); // dünn / Schutz
    if (draw && mix((heads ? 0.55 : 0.3) * Math.min(1, 0.4 + a.bluff))) return potRaise(ctx, between(0.55, 0.7)); // Semi-Bluff
    if (ctx.street === 1 && ctx.wasAggressor && ctx.nOpp <= 2 && mix(0.45 * Math.min(1.3, bluffy))) return potRaise(ctx, 0.33); // C-Bet
    if (heads && last && ctx.street >= 2 && eq1 < 0.2 && mix(0.18 * bluffy)) return potRaise(ctx, 0.6); // Bluff in Position
    return CHECK;
  }

  const odds = ctx.toCall / (ctx.pot + ctx.toCall);
  if (eq1 > 0.88 && ctx.canRaise) return mix(0.7) ? potRaise(ctx, between(0.8, 1.0) * a.big) : CALL;
  if (eq1 > 0.75 && ctx.canRaise && mix(0.3)) return potRaise(ctx, 0.7 * a.big);
  if (draw && heads && ctx.canRaise && mix(0.12 * Math.min(1.5, bluffy))) return potRaise(ctx, 0.75); // Semi-Bluff-Raise
  const implied = draw ? 0.05 : ctx.street < 3 ? 0.02 : 0;
  if (eq + implied + a.call > odds + 0.01 + pos * -0.01) return CALL;
  return FOLD;
}

export function decideExpert(ctx: ActCtx, st: Style): Action {
  return ctx.street === 0 ? preflop(ctx, st) : postflop(ctx, st);
}
