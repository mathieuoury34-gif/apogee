// Toutes les écritures de l'interface passent par ici : un seul endroit pour l'horodatage, la propagation
// cloud et l'« Annuler » des toasts (comme PEAnalyze).
import { addDays, daysBetween, mondayOf } from '../domain/dates';
import { newId, nowIso } from '../domain/ids';
import { buildManualSession, existingSourceIds, manualSourceId, type ManualInput } from '../domain/manual';
import { liveRecords, sessionDay } from '../domain/load';
import { planDedupe } from '../domain/dedupe';
import type { Food, Nutri, SessionTemplate, ActualSession, AppData, Athlete, Checkin, CollectionName, Collections, EditableField, EnergyDay, EnergyPart, Interruption, WeightReading, PlannedSession, Race, SleepNight, TrainingPhase, ZoneReading } from '../domain/types';
import { COLLECTIONS } from '../domain/types';
import { applyPreview, type CoachPlan, type Preview } from '../domain/coach';
import { purgePlan } from '../domain/purge';
import { commit, getData } from './store';

export type Snapshot = { coll: CollectionName; id: string; rec: unknown }[];

function snapshot(keys: [CollectionName, string][]): Snapshot {
  const d = getData();
  return keys.map(([coll, id]) => ({ coll, id, rec: (d[coll] as Record<string, unknown>)[id] }));
}
/** Remet les enregistrements dans l'état photographié (avec un horodatage neuf, pour que l'annulation se propage). */
export function restore(s: Snapshot): void {
  commit((tx) => {
    for (const x of s) {
      if (x.rec && !(x.rec as { deleted?: boolean }).deleted) tx.put(x.coll, x.rec as never);
      else tx.remove(x.coll, x.id);
    }
  });
}

// ------------------------------------------------------------------ séances prévues
export function savePlanned(p: PlannedSession): Snapshot {
  const s = snapshot([['planned', p.id]]);
  commit((tx) => tx.put('planned', p));
  return s;
}
export function deletePlanned(id: string): Snapshot {
  const s = snapshot([['planned', id]]);
  commit((tx) => tx.remove('planned', id));
  return s;
}
export function duplicatePlanned(id: string, date: string): PlannedSession | null {
  const src = getData().planned[id];
  if (!src || src.deleted) return null;
  const now = nowIso();
  const copy: PlannedSession = { ...structuredClone(src), id: newId(), plannedDate: date, origin: 'manual', idempotencyKey: null, coachExchangeId: null, createdAt: now, updatedAt: now };
  commit((tx) => tx.put('planned', copy));
  return copy;
}
export function movePlanned(id: string, date: string): Snapshot {
  const src = getData().planned[id];
  const s = snapshot([['planned', id]]);
  if (src && !src.deleted) commit((tx) => tx.put('planned', { ...src, plannedDate: date, editedAt: src.origin === 'coach' ? nowIso() : src.editedAt ?? null }));
  return s;
}
/** Copie toutes les séances prévues d'une semaine vers une autre (nouveaux identifiants, origine « manuelle »). */
export function copyWeek(srcMonday: string, dstMonday: string): { snap: Snapshot; count: number } {
  const d = getData();
  const src = Object.values(d.planned).filter((p) => !p.deleted && p.plannedDate >= srcMonday && p.plannedDate <= addDays(srcMonday, 6));
  const now = nowIso();
  const copies = src.map((p) => ({ ...structuredClone(p), id: newId(), plannedDate: addDays(dstMonday, daysBetween(srcMonday, p.plannedDate)), origin: 'manual' as const, idempotencyKey: null, coachExchangeId: null, createdAt: now, updatedAt: now, editedAt: null }));
  const snap = snapshot(copies.map((c) => ['planned', c.id] as [CollectionName, string]));
  commit((tx) => copies.forEach((c) => tx.put('planned', c)));
  return { snap, count: copies.length };
}

export function weekPlanned(monday: string): PlannedSession[] {
  return Object.values(getData().planned).filter((p) => !p.deleted && p.plannedDate >= monday && p.plannedDate <= addDays(monday, 6));
}

// ------------------------------------------------------------------ semaines types
export function saveTemplate(t: { name: string; kind: 'session' | 'week'; items: SessionTemplate['items'] }): SessionTemplate {
  const now = nowIso();
  const rec: SessionTemplate = { id: newId(), updatedAt: now, createdAt: now, name: t.name.trim(), kind: t.kind, items: structuredClone(t.items) };
  commit((tx) => tx.put('templates', rec));
  return rec;
}
export function templateFromWeek(name: string, monday: string): SessionTemplate | null {
  const list = weekPlanned(monday);
  if (!list.length) return null;
  return saveTemplate({ name, kind: 'week', items: list.map((p) => ({ offset: daysBetween(monday, p.plannedDate), discipline: p.discipline, title: p.title, notes: p.notes, blocks: p.blocks })) });
}
export function deleteTemplate(id: string): Snapshot {
  const s = snapshot([['templates', id]]);
  commit((tx) => tx.remove('templates', id));
  return s;
}
/** Ajoute au calendrier les séances d'un modèle : `date` est un jour de la semaine à remplir (le lundi sert de base). */
export function applyTemplate(t: SessionTemplate, date: string): { snap: Snapshot; count: number } {
  const now = nowIso();
  const base = t.kind === 'week' ? mondayOf(date) : date;
  const copies: PlannedSession[] = t.items.map((it) => ({ id: newId(), updatedAt: now, createdAt: now, discipline: it.discipline, plannedDate: addDays(base, it.offset), title: it.title, notes: it.notes, origin: 'manual', idempotencyKey: null, coachExchangeId: null, blocks: structuredClone(it.blocks) }));
  const snap = snapshot(copies.map((c) => ['planned', c.id] as [CollectionName, string]));
  commit((tx) => copies.forEach((c) => tx.put('planned', c)));
  return { snap, count: copies.length };
}

export function addPlannedBulk(list: PlannedSession[]): void {
  commit((tx) => list.forEach((p) => tx.put('planned', p)));
}

// ------------------------------------------------------------------ séances réalisées
export function addManualSessions(inputs: ManualInput[]): { inserted: ActualSession[]; duplicates: number } {
  const known = existingSourceIds(getData());
  const inserted: ActualSession[] = [];
  let duplicates = 0;
  for (const i of inputs) {
    const sid = manualSourceId(i);
    if (known.has(sid)) { duplicates++; continue; }
    known.add(sid);
    inserted.push(buildManualSession(i));
  }
  if (inserted.length) commit((tx) => inserted.forEach((s) => tx.put('actual', s)));
  return { inserted, duplicates };
}

/** Édition : l'identité de la séance ne change jamais ; les champs touchés passent en assise « saisie ». */
export function editActual(id: string, input: ManualInput): Snapshot {
  const cur = getData().actual[id];
  const s = snapshot([['actual', id]]);
  if (!cur || cur.deleted) return s;
  const edited = new Set<EditableField>(cur.edited);
  const durationSec = Math.round(input.durationMin * 60);
  const distanceM = input.distanceKm === null ? null : input.distanceKm * 1000;
  const next: ActualSession = { ...cur, rpe: input.rpe, comment: input.comment ?? cur.comment, subSport: input.discipline === 'OTHER' ? (input.subSport !== undefined ? input.subSport : cur.subSport ?? null) : null, title: input.title !== undefined ? input.title?.trim() || null : cur.title ?? null };
  const day = sessionDay(cur);
  if (input.date !== day) {
    edited.add('date');
    const shift = Date.parse(input.date + 'T00:00:00Z') - Date.parse(day + 'T00:00:00Z');
    next.startAt = new Date(Date.parse(cur.startAt) + shift).toISOString();
  }
  if (input.discipline !== cur.discipline) { edited.add('discipline'); next.discipline = input.discipline; }
  if (durationSec !== cur.durationSec) { edited.add('durationSec'); next.durationSec = durationSec; }
  if ((distanceM ?? null) !== (cur.distanceM ?? null) && !(distanceM && cur.distanceM && Math.abs(distanceM - cur.distanceM) < 1)) { edited.add('distanceM'); next.distanceM = distanceM; }
  if ((input.avgHrBpm ?? null) !== (cur.avgHrBpm === null ? null : Math.round(cur.avgHrBpm))) { edited.add('avgHrBpm'); next.avgHrBpm = input.avgHrBpm; }
  if (input.elevationM !== undefined && (input.elevationM ?? null) !== (cur.elevationGainM === null || cur.elevationGainM === undefined ? null : Math.round(cur.elevationGainM))) { edited.add('elevationGainM'); next.elevationGainM = input.elevationM; }
  if (input.descentM !== undefined && (input.descentM ?? null) !== (cur.elevationLossM === null || cur.elevationLossM === undefined ? null : Math.round(cur.elevationLossM))) { edited.add('elevationLossM'); next.elevationLossM = input.descentM; }
  next.endAt = new Date(Date.parse(next.startAt) + next.durationSec * 1000).toISOString();
  next.avgSpeedMs = next.distanceM && next.durationSec ? next.distanceM / next.durationSec : null;
  next.edited = cur.source === 'manual' ? [] : [...edited];
  commit((tx) => tx.put('actual', next));
  return s;
}

/** Donne (ou retire, avec une chaîne vide) un titre à une séance réalisée, et — pour « Autre » — choisit son pictogramme. N'altère aucune mesure. */
export function setActualLook(id: string, look: { title: string; subSport?: string | null }): Snapshot {
  const cur = getData().actual[id];
  const s = snapshot([['actual', id]]);
  if (cur && !cur.deleted) {
    const next: ActualSession = { ...cur, title: look.title.trim() || null };
    if (look.subSport !== undefined && cur.discipline === 'OTHER') next.subSport = look.subSport;
    commit((tx) => tx.put('actual', next));
  }
  return s;
}

export function deleteActual(id: string): Snapshot {
  const d = getData();
  const pairs = liveRecords(d.bricks).filter((b) => b.firstId === id || b.secondId === id).map((b) => ['bricks', b.id] as [CollectionName, string]);
  const s = snapshot([['actual', id], ['series', id], ...pairs]);
  commit((tx) => { tx.remove('actual', id); tx.remove('series', id); pairs.forEach(([c, x]) => tx.remove(c, x)); });
  return s;
}

export function setFeedback(id: string, rpe: number | null, comment: string | null): void {
  const cur = getData().actual[id];
  if (!cur || cur.deleted) return;
  commit((tx) => tx.put('actual', { ...cur, rpe, comment: comment && comment.trim() ? comment.trim() : null }));
}

/** Étapes d'intervalles corrigées à la main (`null` = revenir au prévu). */
export function setStepsEdit(id: string, edit: { i: number; sec: number }[] | null): void {
  const cur = getData().actual[id];
  if (!cur || cur.deleted) return;
  const next: ActualSession = { ...cur };
  if (edit === null) delete next.stepsEdit; else next.stepsEdit = edit;
  commit((tx) => tx.put('actual', next));
}

/** `undefined` = revenir à l'automatique, `null` = « n'était pas prévue », sinon id du prévu. */
export function setManualLink(id: string, plannedId: string | null | undefined): void {
  const cur = getData().actual[id];
  if (!cur || cur.deleted) return;
  const next: ActualSession = { ...cur };
  if (plannedId === undefined) delete next.manualPlannedId; else next.manualPlannedId = plannedId;
  commit((tx) => tx.put('actual', next));
}

export function brickDecision(a: ActualSession, b: ActualSession, status: 'confirmed' | 'declined'): void {
  const [first, second] = a.startAt <= b.startAt ? [a, b] : [b, a];
  commit((tx) => tx.put('bricks', { id: newId(), updatedAt: '', firstId: first.id, secondId: second.id, day: sessionDay(first), status }));
}

// ------------------------------------------------------------------ profil, course, zones
export function saveAthlete(a: Omit<Athlete, 'id' | 'updatedAt'>): void {
  commit((tx) => tx.put('athlete', { ...a, id: 'main', updatedAt: '' }));
}
// ------------------------------------------------------------------ alimentation
/** Ajoute ou modifie un produit de la banque d'aliments (`base` = identifiant du produit par défaut qu'il remplace). */
export function saveFood(f: Omit<Food, 'id' | 'updatedAt'> & { id?: string }): Food {
  const rec = { ...f, id: f.id ?? newId(), updatedAt: '' } as Food;
  commit((tx) => tx.put('foods', rec));
  return rec;
}
/** Un produit ajouté (ou une version modifiée d'un produit par défaut) est supprimé : le produit par défaut revient s'il y en avait un. */
export function removeFood(id: string): Snapshot {
  const snap = snapshot([['foods', id]]);
  commit((tx) => tx.remove('foods', id));
  return snap;
}
/** Masque un produit par défaut (on le rétablit en supprimant cet enregistrement, ou avec `resetFoods`). */
export function hideDefaultFood(defaultId: string): Snapshot {
  const id = 'hide:' + defaultId;
  const snap = snapshot([['foods', id]]);
  commit((tx) => tx.put('foods', { id, updatedAt: '', base: defaultId, hidden: true, category: 'drink', name: '', unit: '', massG: 1, liquid: false, kcal100: null, carbs100: 0, protein100: null, salt100: null, caffeineMg: null, mixed: false } as Food));
  return snap;
}
/** Rétablit tous les produits par défaut masqués ou modifiés. */
export function resetFoods(): void {
  commit((tx) => { for (const f of liveRecords(getData().foods)) if (f.base) tx.remove('foods', f.id); });
}
function putNutri(id: string, patch: (cur: Nutri) => Nutri): void {
  const c = getData().nutri[id];
  const cur: Nutri = c && !c.deleted ? c : { id, updatedAt: '' };
  commit((tx) => tx.put('nutri', patch(cur)));
}
/** Réglages d'alimentation (caféine proposée ou non). */
export function setNutriMain(patch: { caffeine?: boolean; diet?: string[]; favorites?: string[]; recovery?: 'full' | 'light'; detail?: 'simple' | 'full' }): void { putNutri('main', (c) => ({ ...c, ...patch })); }
/** Choix propres à une séance prévue : journée chaude, intensité imposée (`null` = estimée). */
export function setNutriSession(plannedId: string, patch: { hot?: boolean; intensity?: Nutri['intensity'] }): void { putNutri(plannedId, (c) => ({ ...c, ...patch })); }
/** Aliments choisis par l'athlète pour un moment du plan (`null` = retour au calcul ; sans identifiant de moment : tout le plan). */
export function setNutriEdit(plannedId: string, eventId: string | null, list: { foodId: string; qty: number }[] | null): void {
  putNutri(plannedId, (c) => {
    if (eventId === null) { const { edits: _e, times: _t, ...rest } = c; void _e; void _t; return rest; }
    const edits = { ...(c.edits ?? {}) };
    if (list === null) delete edits[eventId]; else edits[eventId] = list;
    return { ...c, edits };
  });
}
/** Heure du repas d'avant ou d'après choisie par l'athlète (minutes depuis le début de la séance ; `null` = heure du calcul). */
export function setNutriTime(plannedId: string, eventId: string, atMin: number | null): void {
  putNutri(plannedId, (c) => {
    const times = { ...(c.times ?? {}) };
    if (atMin === null) delete times[eventId]; else times[eventId] = atMin;
    return { ...c, times };
  });
}
/** Plusieurs moments d'un coup (déplacer une prise = vider l'ancien moment et remplir le nouveau) : `null` rend le moment au calcul. */
export function setNutriEdits(plannedId: string, patch: Record<string, { foodId: string; qty: number }[] | null>): void {
  putNutri(plannedId, (c) => {
    const edits = { ...(c.edits ?? {}) };
    for (const [k, v] of Object.entries(patch)) { if (v === null) delete edits[k]; else edits[k] = v; }
    return { ...c, edits };
  });
}
/** Cloche de rappel d'un moment du plan (`null` = retirée). */
export function setNutriBell(plannedId: string, key: string, bell: { startMin: number | null } | null): void {
  putNutri(plannedId, (c) => {
    const bells = { ...(c.bells ?? {}) };
    if (bell === null) delete bells[key]; else bells[key] = bell;
    return { ...c, bells };
  });
}

export function saveRace(r: Omit<Race, 'id' | 'updatedAt' | 'targetRevisedAt'>): void {
  const cur = getData().race.main;
  const revised = cur && !cur.deleted && cur.targetTotalSeconds === r.targetTotalSeconds ? cur.targetRevisedAt : r.targetTotalSeconds !== null ? nowIso() : cur?.targetRevisedAt ?? null;
  commit((tx) => tx.put('race', { ...r, id: 'main', updatedAt: '', targetRevisedAt: revised }));
}
export function addZone(z: Omit<ZoneReading, 'id' | 'updatedAt'>): void {
  commit((tx) => tx.put('zones', { ...z, id: newId(), updatedAt: '' }));
}
export function deleteZone(id: string): Snapshot {
  const s = snapshot([['zones', id]]);
  commit((tx) => tx.remove('zones', id));
  return s;
}

// ------------------------------------------------------------------ périodisation, interruptions
export function savePhase(p: TrainingPhase): void { commit((tx) => tx.put('phases', p)); }
export function deletePhase(id: string): Snapshot { const s = snapshot([['phases', id]]); commit((tx) => tx.remove('phases', id)); return s; }
export function saveInterruption(i: Interruption): void { commit((tx) => tx.put('interruptions', i)); }
export function deleteInterruption(id: string): Snapshot { const s = snapshot([['interruptions', id]]); commit((tx) => tx.remove('interruptions', id)); return s; }

// ------------------------------------------------------------------ coach
export function applyCoach(pv: Preview, plan: CoachPlan, hash: string): void {
  const { mutations } = applyPreview(getData(), pv, plan, hash);
  commit((tx) => {
    mutations.puts.forEach((p) => tx.put(p.coll, p.rec as never));
    mutations.deletes.forEach((x) => tx.remove(x.coll, x.id));
  });
}
export function logExport(sessions: ActualSession[]): void {
  const now = nowIso();
  commit((tx) => tx.put('exchanges', { id: newId(), updatedAt: '', direction: 'export', schemaVersion: 'apogee/1', occurredAt: now, status: 'applied', operationCount: sessions.length, payloadHash: null, planValidUntil: null, exportSessions: sessions.map((s) => ({ discipline: s.discipline, day: sessionDay(s) })), error: null }));
}

/** Efface tout (pierres tombales : l'effacement se propage aux autres appareils connectés). */
export function deleteEverything(): number {
  const d = getData();
  let n = 0;
  commit((tx) => { for (const c of COLLECTIONS) for (const id of Object.keys(d[c])) { tx.remove(c, id); n++; } });
  return n;
}

/** Efface tout l'historique daté avant `cutoff` (voir domain/purge.ts) ; renvoie de quoi annuler. */
export function purgeBefore(cutoff: string): { snap: Snapshot; count: number } {
  const keys = purgePlan(getData(), cutoff);
  const snap = snapshot(keys);
  commit((tx) => { for (const [c, id] of keys) tx.remove(c, id); });
  return { snap, count: keys.length };
}

export function blank<K extends CollectionName>(_c: K, rec: Omit<Collections[K], 'id' | 'updatedAt'>): Collections[K] {
  return { ...rec, id: newId(), updatedAt: '' } as Collections[K];
}

export type { AppData };

/**
 * Fusionne les séances réalisées en double (même identifiant Garmin) : voir domain/dedupe.ts.
 * Rend le nombre de doublons supprimés. Sans doublon, ne touche à rien.
 */
export function mergeDuplicateActuals(): number {
  const d = getData();
  const plan = planDedupe(d);
  if (!plan.drop.length) return 0;
  commit((tx) => {
    plan.put.forEach((a) => tx.put('actual', a));
    for (const id of plan.drop) { tx.remove('actual', id); tx.remove('series', id); }
    for (const b of liveRecords(d.bricks)) {
      const first = plan.remap.get(b.firstId) ?? b.firstId, second = plan.remap.get(b.secondId) ?? b.secondId;
      if (first !== b.firstId || second !== b.secondId) tx.put('bricks', { ...b, firstId: first, secondId: second });
    }
  });
  return plan.drop.length;
}

// ------------------------------------------------------------------ poids (saisie à la main)
/** Enregistre une pesée du jour. Une pesée saisie à la main n'est jamais écrasée par Health Connect. */
export function saveWeight(day: string, kg: number): Snapshot {
  const s = snapshot([['weight', day]]);
  const rec: WeightReading = { id: day, updatedAt: nowIso(), day, kg: Math.round(kg * 10) / 10, source: 'manual' };
  commit((tx) => tx.put('weight', rec));
  return s;
}
export function deleteWeight(day: string): Snapshot {
  const s = snapshot([['weight', day]]);
  commit((tx) => tx.remove('weight', day));
  return s;
}

// ------------------------------------------------------------------ sommeil : validation / correction d'une nuit
/** Heures locales de coucher et de lever (secondes depuis minuit) d'une nuit finissant le jour `nightDate`. Un coucher après le lever est celui de la veille. */
export function saveSleepNight(nightDate: string, bedSec: number, wakeSec: number, offsetMin: number): Snapshot {
  const s = snapshot([['sleep', nightDate]]);
  const base = Date.parse(nightDate + 'T00:00:00Z') - offsetMin * 60_000;
  const endMs = base + wakeSec * 1000;
  const startMs = base + (bedSec <= wakeSec ? 0 : -86_400_000) + bedSec * 1000;
  const rec: SleepNight = { id: nightDate, updatedAt: nowIso(), nightDate, startAt: new Date(startMs).toISOString(), endAt: new Date(endMs).toISOString(), zoneOffsetMinutes: offsetMin, durationSec: Math.round((endMs - startMs) / 1000), fromStages: true, edited: true, sourceId: 'manual' };
  commit((tx) => tx.put('sleep', rec));
  return s;
}
/** Rend la nuit à la montre : la valeur de Health Connect revient à la prochaine lecture. */
export function resetSleepNight(nightDate: string): Snapshot {
  const s = snapshot([['sleep', nightDate]]);
  commit((tx) => tx.remove('sleep', nightDate));
  return s;
}

// ------------------------------------------------------------------ pas, calories : correction d'un jour d'après Garmin Connect
export interface EnergyEdit { steps?: number | null; floors?: number | null; activeKcal?: number | null; totalKcal?: number | null }
/** Corrige un jour : seules les valeurs fournies sont écrites et marquées « à la main » ; la montre ne les écrase plus. */
export function saveEnergyDay(day: string, v: EnergyEdit): Snapshot {
  const s = snapshot([['energy', day]]);
  const live = getData().energy[day];
  const cur: EnergyDay = live && !live.deleted ? live : { id: day, updatedAt: '', day, activeKcal: null, totalKcal: null, source: 'health' };
  const edited = new Set<EnergyPart>(cur.edited ?? []);
  const next: EnergyDay = { ...cur, updatedAt: nowIso() };
  const r = (x: number) => Math.max(0, Math.round(x));
  if (v.steps != null) { next.steps = r(v.steps); edited.add('steps'); }
  if (v.floors != null) { next.floors = r(v.floors); edited.add('floors'); }
  if (v.activeKcal != null && v.totalKcal != null) { next.activeKcal = r(v.activeKcal); next.totalKcal = r(v.totalKcal); next.basalKcal = next.totalKcal - next.activeKcal; edited.add('kcal'); }
  next.edited = [...edited];
  commit((tx) => tx.put('energy', next));
  return s;
}
/** Rend des parties du jour à la montre : elles sont vidées et reprises dans Health Connect à la prochaine lecture. */
export function resetEnergyDay(day: string, parts: EnergyPart[]): Snapshot {
  const s = snapshot([['energy', day]]);
  const live = getData().energy[day];
  if (!live || live.deleted) return s;
  const next: EnergyDay = { ...live, updatedAt: nowIso(), edited: (live.edited ?? []).filter((p) => !parts.includes(p)) };
  if (parts.includes('steps')) next.steps = null;
  if (parts.includes('floors')) next.floors = null;
  if (parts.includes('kcal')) { next.activeKcal = null; next.totalKcal = null; next.basalKcal = null; }
  if (!next.edited!.length) delete next.edited;
  if (!next.activeKcal && !next.totalKcal && !next.steps && !next.floors) commit((tx) => tx.remove('energy', day));
  else commit((tx) => tx.put('energy', next));
  return s;
}

// ------------------------------------------------------------------ calories : journal de repas
export function addMeal(day: string, kcal: number, label: string | null): Snapshot {
  const id = newId();
  const s = snapshot([['meals', id]]);
  commit((tx) => tx.put('meals', { id, updatedAt: '', day, kcal: Math.round(kcal), label: label && label.trim() ? label.trim() : null }));
  return s;
}
export function deleteMeal(id: string): Snapshot {
  const s = snapshot([['meals', id]]);
  commit((tx) => tx.remove('meals', id));
  return s;
}

// ------------------------------------------------------------------ point hebdomadaire
export function saveCheckin(c: Omit<Checkin, 'updatedAt'>): Snapshot {
  const s = snapshot([['checkins', c.week]]);
  commit((tx) => tx.put('checkins', { ...c, id: c.week, updatedAt: '' }));
  return s;
}
export function deleteCheckin(week: string): Snapshot {
  const s = snapshot([['checkins', week]]);
  commit((tx) => tx.remove('checkins', week));
  return s;
}
