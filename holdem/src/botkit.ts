// Gemeinsame Bausteine für alle Bots und Modelle: Typen und Hilfsfunktionen für Einsätze.
export type Action =
  | { type: 'fold' }
  | { type: 'check' }
  | { type: 'call' }
  | { type: 'raise'; to: number }; // "to" = Gesamteinsatz dieser Setzrunde

/** Alles, was ein Spieler (Bot oder Mensch) vor seiner Entscheidung sieht. */
export interface ActCtx {
  hole: number[];
  board: number[];
  pot: number; // gesamter Pot inkl. aktueller Einsätze
  toCall: number; // so viel kostet das Mitgehen (höchstens der Stack)
  stack: number;
  bet: number; // bereits gesetzt in dieser Runde
  currentBet: number; // höchster Einsatz dieser Runde
  minRaiseTo: number;
  maxTo: number; // All-in
  bb: number;
  nOpp: number; // Gegner, die noch in der Hand sind
  street: number; // 0 preflop, 1 flop, 2 turn, 3 river
  canRaise: boolean;
  canCheck: boolean;
  behind: number; // Spieler, die nach mir noch handeln müssen (0 = ich bin zuletzt dran)
  foeLevels: number[]; // je Gegner: 0 unbekannt, 1 hat gesetzt, 2 hat groß gesetzt
  foldRate: number; // wie oft die Gegner im Schnitt gegen Einsätze folden (0..1)
  /** Gedächtnis dieses Spiels über die Gegner in der Hand (Durchschnitt): freiwilliges Spielen, Preflop-Raise, Aggression, Fold nach dem Flop. */
  read?: { vpip: number; pfr: number; aggr: number; foldPost: number; hands: number };
  wasAggressor: boolean; // ich habe preflop erhöht
  /** Je Gegner (wie foeLevels): vermutete Preflop-Range als Anteil der besten Starthände (1 = alle). */
  foeRanges?: number[];
  /** Je Gegner: stärkste Preflop-Aktion in dieser Hand (0 nur Blind oder Check, 1 Call, 2 Raise, 3 Re-Raise). */
  foePre?: number[];
}

export interface Style {
  name: string;
  desc: string;
  loose: number; // spielt mehr Hände
  agg: number; // erhöht statt mitzugehen
  bluff: number; // Bluff-Häufigkeit
  brain?: (ctx: ActCtx, st: Style) => Action; // eigene Entscheidungslogik statt decide
  bedtime?: string; // nach dem Pleitegehen, z. B. „geht ins Bett“: im Cash Game kauft er nicht nach, ein neuer Spieler nimmt seinen Platz
}

export const BOT_ITERS = { n: 500 };

export const r5 = (n: number) => Math.round(n / 5) * 5;
export const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/** Erhöhung auf `to`, begrenzt auf das Erlaubte. Große Erhöhungen werden zum All-in. */
export function clampRaise(ctx: ActCtx, to: number): Action {
  let t = r5(to);
  t = Math.max(ctx.minRaiseTo, Math.min(ctx.maxTo, t));
  if (ctx.maxTo - t <= ctx.bb * 2) t = ctx.maxTo;
  if (t - ctx.bet >= 0.5 * (ctx.bet + ctx.stack)) t = ctx.maxTo;
  return { type: 'raise', to: t };
}

export function potRaise(ctx: ActCtx, frac: number): Action {
  return clampRaise(ctx, ctx.currentBet + frac * (ctx.pot + ctx.toCall));
}

export const position = (ctx: ActCtx) => 1 - ctx.behind / Math.max(1, ctx.nOpp); // 0 = früh, 1 = Button

/**
 * Anpassung an die Gegner in der Hand, aus dem Gedächtnis dieses Spiels (gilt erst nach 8 Händen, vorher neutral).
 * - bluff: Faktor für Bluffs. Gegen Calling Stations (spielen viel, folden selten) deutlich weniger, gegen Folder mehr.
 * - thin: um so viel sinkt die Gewinnchance, ab der für Value gesetzt wird (gegen Calling Stations dünner setzen).
 * - big: Faktor für Value-Einsatzgrößen (eine Station zahlt auch große Einsätze).
 * - call: um so viel lockerer (negativ: strenger) wird gegen einen Einsatz mitgegangen. Wer selten setzt und plötzlich setzt
 *   oder erhöht, hat meist etwas: dann strenger. Wer sehr viel setzt, blufft öfter: dann lockerer.
 * - station: die Gegner rufen fast alles.
 */
export function adapt(ctx: ActCtx): { bluff: number; thin: number; big: number; call: number; station: boolean } {
  const rd = ctx.read && ctx.read.hands >= 8 ? ctx.read : undefined;
  if (!rd) return { bluff: clamp(ctx.foldRate / 0.35, 0.5, 1.6), thin: 0, big: 1, call: 0, station: false };
  const station = rd.foldPost < 0.3 && rd.vpip > 0.4;
  // 0 = normal, 1 = foldet kaum und spielt viele Hände (nur dann lohnt dünnes Value-Setzen)
  const sticky = clamp((0.35 - rd.foldPost) / 0.15, 0, 1) * clamp((rd.vpip - 0.22) / 0.13, 0, 1);
  const bluff = clamp(rd.foldPost / 0.35, 0.3, 2) * (station ? 0.35 : 1 - 0.4 * sticky);
  const call = rd.aggr < 0.8 ? -0.05 * clamp((0.8 - rd.aggr) / 0.4, 0, 1) - 0.01 : rd.aggr > 1.6 ? 0.03 * clamp((rd.aggr - 1.6) / 1, 0, 1) + 0.01 : 0;
  return { bluff, thin: 0.08 * sticky, big: 1 + 0.3 * sticky, call, station };
}
