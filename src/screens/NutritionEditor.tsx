// « Adapter l'alimentation » et vue de la carte : un éditeur visuel en trois onglets (Avant, Pendant, Après).
// Chaque apport se lit sur une jauge (la zone verte est le conseil), le pendant se règle sur une frise du temps : on touche une prise,
// on change son heure et ses aliments, on en ajoute une là où il y a un trou. La carte de la séance affiche la même présentation sans les
// boutons de réglage (`NutritionView`). Tout est recalculé à l'affichage ; seuls les choix sont enregistrés.
import { $t } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { Segmented, Sheet, showToast } from '../ui/kit';
import { native } from '../native/bridge';
import { IntField } from '../ui/wheels';
import { Icon } from '../ui/icons';
import { useCalc } from '../data/store';
import { setNutriEdit, setNutriEdits, setNutriTime } from '../data/actions';
import { today } from '../domain/dates';
import { CATEGORIES, carbsOf, foodIcon, resolveBank, stepOf, type BankFood } from '../domain/foods';
import { checkPlan, hourlyCarbs, isDrinkEv, isSlotEv, leadText, nutritionForSession, qtyText, slotId, slotLeg, slotMinute, suggestSlotMin, type Check, type Intake, type NutriEvent, type NutriPlan } from '../domain/nutrition';
import { DISCIPLINE_LABEL, duration } from '../ui/format';
import type { PlannedSession } from '../domain/types';
import type { useLocalSheet } from '../ui/menu';

type Tab = NutriEvent['phase'];
type Pick = { foodId: string; qty: number };
const PHASE_FG: Record<Tab, string> = { before: 'var(--info)', during: 'var(--d-STRENGTH)', after: 'var(--warning)' };
const SLOT_CATS = ['bar', 'gel', 'fruit', 'paste', 'candy', 'salty', 'salt'];
const DRINK_CATS = ['drink', 'salt'];

const stateOf = (got: number, lo: number, hi: number): Check['state'] => (got < lo * 0.88 ? 'low' : got > hi * 1.15 ? 'high' : 'ok');
const asPicks = (e: NutriEvent): Pick[] => e.items.map((x) => ({ foodId: x.foodId, qty: Math.round(x.qty * 1000) / 1000 }));
const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** Quantité posée à l'ajout d'un produit : une portion entière (une demi-barre n'est qu'un cran de réglage). */
const firstQty = (f: BankFood) => Math.max(stepOf(f), 1);

/** Jauge d'un apport : la zone du conseil en vert clair, la barre pleine pour ce que le plan apporte. */
function Gauge({ c }: { c: Check }) {
  const max = Math.max(c.hi * 1.4, c.got * 1.1, 1);
  const at = (v: number) => Math.min(100, (v / max) * 100);
  const ok = c.state === 'ok';
  return (
    <div className="ned-gauge" role="img" aria-label={`${c.label} : ${c.got} ${c.unit} (${c.lo}–${c.hi})`}>
      <div className="between" style={{ gap: 8 }}>
        <span className="t-caption">{c.label}</span>
        <span className="t-caption-strong" style={{ color: ok ? 'var(--success-text)' : 'var(--warning-text)' }}>{c.got} {c.unit}</span>
      </div>
      <div className="ned-track">
        <span className="ned-zone" style={{ left: at(c.lo) + '%', width: Math.max(1, at(c.hi) - at(c.lo)) + '%' }} />
        <span className="ned-fill" style={{ width: at(c.got) + '%', background: ok ? 'var(--success)' : 'var(--warning)' }} />
      </div>
      <div className="ned-scale" aria-hidden="true"><span style={{ left: at(c.lo) + '%' }}>{c.lo}</span>{c.hi !== c.lo && <span style={{ left: at(c.hi) + '%' }}>{c.hi}</span>}</div>
    </div>
  );
}

/** Une ligne d'aliment : − / quantité / + et la corbeille. */
function ItemRow({ x, f, onStep }: { x: Intake; f?: BankFood; onStep?: (dir: 1 | -1) => void }) {
  return (
    <div className="row" style={{ gap: 'var(--space-8)' }}>
      <span className="nico"><Icon name={f ? foodIcon(f) : 'f-utensils'} size={18} /></span>
      <span className="stack grow" style={{ gap: 0, minWidth: 0 }}><span className="t-strong ellipsis">{x.name}</span><span className="t-caption c-moderate">{Math.round(x.carbsG)} g</span></span>
      {onStep && <button type="button" className="icon-btn" aria-label={$t("Moins")} onClick={() => onStep(-1)}><Icon name="minus" size={20} /></button>}
      <span className="t-strong" style={{ minWidth: onStep ? 56 : 0, textAlign: onStep ? "center" : "right", whiteSpace: "nowrap" }}>{x.ml > 0 ? Math.round(x.ml / 10) * 10 + ' ml' : qtyText(x)}</span>
      {onStep && <button type="button" className="icon-btn" aria-label={$t("Plus")} onClick={() => onStep(1)}><Icon name="plus" size={20} /></button>}
    </div>
  );
}

/** Les produits de la banque à poser : un bouton par catégorie, puis les produits de la catégorie touchée. */
function Picker({ bank, cats, onPick }: { bank: BankFood[]; cats: string[]; onPick: (f: BankFood) => void }) {
  const list = CATEGORIES().filter((c) => cats.includes(c.id) && bank.some((f) => f.category === c.id));
  const [cat, setCat] = useState<string>(list[0]?.id ?? '');
  const now = list.some((c) => c.id === cat) ? cat : list[0]?.id ?? '';
  if (!list.length) return <span className="t-caption c-moderate">{$t("Aucun favori dans cette catégorie.")}</span>;
  return (
    <div className="stack" style={{ gap: 'var(--space-8)' }}>
      <div className="row wrap" style={{ gap: 'var(--space-6)' }}>
        {list.map((c) => <button key={c.id} type="button" className="chip" aria-pressed={now === c.id} onClick={() => setCat(c.id)}>{c.label}</button>)}
      </div>
      <div className="ned-foods">
        {bank.filter((f) => f.category === now).map((f) => (
          <button key={f.id} type="button" className="ned-food" onClick={() => onPick(f)}>
            <span className="nico"><Icon name={foodIcon(f)} size={18} /></span>
            <span className="stack" style={{ gap: 0, textAlign: 'left', minWidth: 0 }}><span className="t-strong ellipsis">{f.builtin ? $t(f.name) : f.name}</span><span className="t-caption c-moderate">{$t("{0} g de glucides", { 0: Math.round(carbsOf(f)) })}</span></span>
            <Icon name="plus" size={18} />
          </button>
        ))}
      </div>
    </div>
  );
}

/** Les aliments d'un moment (avant, après, boisson) : lignes réglables et ajout. */
function EventItems({ e, bank, byId, cats, save, open, ro }: { e: NutriEvent; bank: BankFood[]; byId: Map<string, BankFood>; cats: string[]; save: (list: Pick[]) => void; open?: boolean; ro?: boolean }) {
  const [adding, setAdding] = useState(!!open);
  const cur = asPicks(e);
  const step = (i: number, dir: 1 | -1) => { const l = cur.map((x) => ({ ...x })); const q = r3(l[i].qty + dir * ((f) => (f ? stepOf(f) : 1))(byId.get(l[i].foodId))); if (q < 0.04) l.splice(i, 1); else l[i].qty = q; save(l); };
  const add = (f: BankFood) => { const l = cur.map((x) => ({ ...x })); const ex = l.find((x) => x.foodId === f.id); if (ex) ex.qty = r3(ex.qty + stepOf(f)); else l.push({ foodId: f.id, qty: firstQty(f) }); save(l); };
  return (
    <div className="stack" style={{ gap: 'var(--space-8)' }}>
      {e.items.map((x, i) => <ItemRow key={x.foodId} x={x} f={byId.get(x.foodId)} onStep={ro ? undefined : (d) => step(i, d)} />)}
      {e.items.length === 0 && <span className="t-caption c-moderate">{e.text ?? $t("Aucun aliment")}</span>}
      {!ro && <button type="button" className="btn btn-tertiary" style={{ alignSelf: 'flex-start' }} aria-expanded={adding} onClick={() => setAdding(!adding)}><Icon name={adding ? 'close' : 'plus'} size={18} />{adding ? $t("Fermer") : $t("Ajouter un aliment")}</button>}
      {!ro && adding && <Picker bank={bank} cats={cats} onPick={add} />}
    </div>
  );
}

/** Heure d'un repas d'avant ou d'après : − / + par quarts d'heure. */
function MealTime({ e, D, onChange }: { e: NutriEvent; D: number; onChange?: (atMin: number) => void }) {
  const before = e.phase === 'before';
  const label = before ? $t("{0} avant", { 0: leadText(e.atMin) }) : e.atMin - D <= 0 ? $t("dès la fin") : $t("{0} après la fin", { 0: leadText(e.atMin - D) });
  const lo = before ? -360 : D, hi = before ? -15 : D + 240;
  const move = (dir: 1 | -1) => onChange?.(Math.min(hi, Math.max(lo, e.atMin + dir * 15)));
  if (!onChange) return <span className="row t-caption c-moderate" style={{ gap: 6 }}><Icon name="clock" size={16} />{label}</span>;
  return (
    <div className="row" style={{ gap: 'var(--space-8)' }}>
      <Icon name="clock" size={18} />
      <button type="button" className="icon-btn" aria-label={$t("Plus tôt")} disabled={e.atMin <= lo} onClick={() => move(-1)}><Icon name="minus" size={20} /></button>
      <span className="t-strong" style={{ minWidth: 120, textAlign: 'center' }}>{label}</span>
      <button type="button" className="icon-btn" aria-label={$t("Plus tard")} disabled={e.atMin >= hi} onClick={() => move(1)}><Icon name="plus" size={20} /></button>
    </div>
  );
}

// ------------------------------------------------------------------ frise des prises
interface LegSpan { k: number | null; disc: NutriEvent['leg'] | undefined; from: number; len: number }

function IntakeLine({ plan, slots, legs, sel, onSel, onMove, byId }: { plan: NutriPlan; slots: NutriEvent[]; legs: LegSpan[]; sel: string | null; onSel: (id: string | null) => void; onMove?: (id: string, absMin: number) => void; byId: Map<string, BankFood> }) {
  const D = plan.minutes;
  const pct = (m: number) => Math.min(100, Math.max(0, (m / D) * 100));
  const step = D > 360 ? 120 : D > 180 ? 60 : D > 90 ? 30 : 15;
  const ticks: number[] = [];
  for (let t = 0; t <= D + 1e-6; t += step) ticks.push(t);
  const cells = hourlyCarbs(plan);
  const range = plan.during.carbsPerH;
  const brick = legs.length > 1;
  const box = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  // Déplacement par appui long : la prise se soulève, suit le doigt (par pas de 5 min) et se pose au relâchement.
  const [drag, setDrag] = useState<{ id: string; min: number; merge: boolean } | null>(null);
  const g = useRef<{ id: string; t: number | undefined; x: number; y: number; on: boolean; lastX: number; swallow: boolean; skipCenter: boolean }>({ id: '', t: undefined, x: 0, y: 0, on: false, lastX: 0, swallow: false, skipCenter: false });
  const legFor = (id: string) => legs.find((l) => l.k === slotLeg(id));
  const minuteAt = (clientX: number, id: string) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return 0;
    const abs = ((clientX - r.left) / r.width) * D;
    const L = legFor(id), from = L ? L.from : 0, len = L ? L.len : D;
    return from + Math.min(len - 5, Math.max(5, Math.round((abs - from) / 5) * 5));
  };
  const mergesWith = (id: string, min: number) => {
    const L = legFor(id);
    const nid = slotId(min - (L ? L.from : 0), slotLeg(id));
    return nid !== id && slots.some((e) => e.id === nid && e.items.length > 0);
  };
  const refresh = () => {
    const id = g.current.id;
    const m = minuteAt(g.current.lastX, id);
    setDrag((d0) => (d0 && d0.min === m ? d0 : { id, min: m, merge: mergesWith(id, m) }));
  };
  const clearTimer = () => { if (g.current.t !== undefined) { clearTimeout(g.current.t); g.current.t = undefined; } };
  // la prise touchée vient au centre de la frise (sauf pendant et juste après un déplacement au doigt)
  useEffect(() => {
    if (g.current.skipCenter) { g.current.skipCenter = false; return; }
    if (g.current.on) return;
    const el = box.current, mk = el?.querySelector<HTMLElement>('.ned-mk.on');
    if (el && mk) el.scrollTo({ left: mk.offsetLeft - el.clientWidth / 2 + mk.clientWidth / 2, behavior: 'smooth' });
  }, [sel]);
  // près d'un bord, la frise défile toute seule pendant le glissé
  const dragging = !!drag;
  useEffect(() => {
    if (!dragging) return;
    let raf = 0;
    const tick = () => {
      const el = box.current;
      if (el) {
        const r = el.getBoundingClientRect(), x = g.current.lastX, edge = 48;
        const v = x < r.left + edge ? -Math.ceil((r.left + edge - x) / 6) : x > r.right - edge ? Math.ceil((x - (r.right - edge)) / 6) : 0;
        if (v) { el.scrollLeft += Math.max(-14, Math.min(14, v)); refresh(); }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging]);
  useEffect(() => () => clearTimer(), []);
  const down = (e: React.PointerEvent<HTMLButtonElement>, id: string) => {
    if (!onMove || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const el = e.currentTarget, pid = e.pointerId;
    g.current.id = id; g.current.x = e.clientX; g.current.y = e.clientY; g.current.lastX = e.clientX; g.current.on = false;
    clearTimer();
    g.current.t = window.setTimeout(() => {
      g.current.t = undefined; g.current.on = true;
      try { el.setPointerCapture(pid); } catch { /* pointeur déjà relâché */ }
      navigator.vibrate?.(15);
      if (sel !== id) onSel(id);
      setDrag({ id, min: minuteAt(g.current.lastX, id), merge: false });
    }, 420);
  };
  const move = (e: React.PointerEvent<HTMLButtonElement>) => {
    g.current.lastX = e.clientX;
    if (!g.current.on) { if (g.current.t !== undefined && Math.hypot(e.clientX - g.current.x, e.clientY - g.current.y) > 10) clearTimer(); return; }
    refresh();
  };
  const up = () => {
    clearTimer();
    if (!g.current.on) return;
    g.current.on = false; g.current.swallow = true; g.current.skipCenter = true;
    window.setTimeout(() => { g.current.swallow = false; }, 400);
    const id = g.current.id, m = minuteAt(g.current.lastX, id);
    setDrag(null);
    onMove?.(id, m);
  };
  const cancel = () => { clearTimer(); if (g.current.on) { g.current.on = false; setDrag(null); } };
  return (
    <div className="ned-scroll" ref={box}>
    <div className="ned-line" aria-label={$t("Prises pendant la séance")} style={{ minWidth: Math.max(0, Math.round(D * 2.8)) }}>
      <div className="ned-hours" aria-hidden="true">
        {cells.map((c) => {
          const st = range && !brick ? stateOf(c.carbs, range[0] * c.frac, range[1] * c.frac) : null;
          return <span key={c.fromMin} className={'ned-hour' + (st ? ' ' + st : '')} style={{ flex: c.toMin - c.fromMin }}>{c.toMin - c.fromMin >= 25 ? c.carbs + ' g' : ''}</span>;
        })}
      </div>
      <div className="ned-track2" ref={track}>
        {legs.length > 0 && legs.map((l) => <span key={String(l.k)} className="ned-leg" style={{ left: pct(l.from) + '%', width: pct(l.len) + '%' }}><i>{l.disc ? DISCIPLINE_LABEL[l.disc] : ''}</i></span>)}
        {drag && <span className="ned-guide" style={{ left: pct(drag.min) + '%' }} aria-hidden="true"><b>{leadText(drag.min)}{drag.merge ? ' · ' + $t("fusion") : ''}</b></span>}
        {slots.map((e) => {
          const on = sel === e.id;
          const lifted = drag?.id === e.id;
          const f = byId.get(e.items[0]?.foodId ?? '');
          return (
            <button key={e.id} type="button" className={'ned-mk' + (on ? ' on' : '') + (lifted ? ' lift' : '') + (onMove ? ' mv' : '')} style={{ left: pct(lifted ? drag.min : e.atMin) + '%', zIndex: lifted ? 6 : on ? 3 : 1 }}
              onClick={() => { if (g.current.swallow) { g.current.swallow = false; return; } onSel(on ? null : e.id); }} aria-pressed={on}
              onPointerDown={(ev) => down(ev, e.id)} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onContextMenu={(ev: React.MouseEvent) => ev.preventDefault()}
              aria-label={$t("Prise à {0}", { 0: leadText(e.atMin) })}>
              <Icon name={f ? foodIcon(f) : 'f-utensils'} size={16} />
              <span className="ned-mk-g">{Math.round(e.carbsG)}</span>
            </button>
          );
        })}
      </div>
      <div className="ned-axis" aria-hidden="true">{ticks.map((t) => <span key={t} style={{ left: pct(t) + '%', transform: t === 0 ? 'none' : t >= D - 1 ? 'translateX(-100%)' : 'translateX(-50%)' }}>{t === 0 ? '0' : leadText(t)}</span>)}</div>
    </div>
    </div>
  );
}

// ------------------------------------------------------------------ éditeur
interface PanelProps { p: PlannedSession; sh?: ReturnType<typeof useLocalSheet>; ro?: boolean; onBell?: (e: NutriEvent) => void; bells?: Record<string, unknown> }
function Panel({ p, sh, ro = false, onBell, bells }: PanelProps) {
  const { data, d } = useCalc();
  const bank = resolveBank(data);
  const byId = new Map(resolveBank(data, true).map((f) => [f.id, f]));
  const n = nutritionForSession(data, d.refsAt(p.plannedDate), p, bank, today(), (id) => d.links.byPlanned.has(id));
  const plan = n.plan;
  const [tab, setTab] = useState<Tab | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const lastSel = useRef<string | null>(null);
  // un appui ailleurs sur l'écran (hors boutons, champs, fiche de la prise et prises) désélectionne
  const hasSel = !!sel;
  useEffect(() => {
    if (!hasSel) return;
    const on = (ev: MouseEvent) => {
      const t = ev.target as Element | null;
      if (!t || !t.isConnected) return;
      if (t.closest('button, input, select, textarea, a, label, [role="button"], [role="listbox"], .ned-card, .ned-mk')) return;
      setSel(null);
    };
    document.addEventListener('click', on);
    return () => document.removeEventListener('click', on);
  }, [hasSel]);
  if (!plan) return null;
  const opt = data.nutri[p.id] && !data.nutri[p.id].deleted ? data.nutri[p.id] : undefined;
  const hasEdits = Object.keys(opt?.edits ?? {}).length > 0 || Object.keys(opt?.times ?? {}).length > 0;
  const D = plan.minutes;
  const checks = checkPlan(plan);
  const fl = plan.during.fluidPerH;
  const fluidCheck: Check | null = fl && fl[1] > 0 && plan.during.fluidPerHPlanned > 0 ? { phase: 'during', key: 'd-fluid', label: $t("Boisson par heure"), got: plan.during.fluidPerHPlanned, lo: fl[0], hi: fl[1], unit: 'ml', state: stateOf(plan.during.fluidPerHPlanned, fl[0], fl[1]) } : null;
  const has = (ph: Tab) => plan.events.some((e) => e.phase === ph && (e.items.length > 0 || (ph === 'during' && isDrinkEv(e)))) || checks.some((c) => c.phase === ph);
  const phases = (['before', 'during', 'after'] as Tab[]).filter(has);
  const now: Tab = tab && phases.includes(tab) ? tab : phases.includes('during') && D >= 45 ? 'during' : phases[0] ?? 'during';

  const slots = plan.events.filter((e) => e.phase === 'during' && isSlotEv(e));
  const shown = slots.filter((e) => e.items.length > 0 || e.id === sel);
  const drinks = plan.events.filter((e) => e.phase === 'during' && isDrinkEv(e));
  const legs: LegSpan[] = drinks.filter((e) => e.leg).map((e) => ({ k: slotLeg(e.id), disc: e.leg, from: e.atMin, len: (e.toMin ?? D) - e.atMin }));
  const legOf = (id: string) => legs.find((l) => l.k === slotLeg(id));
  const selEv = sel ? slots.find((e) => e.id === sel) ?? null : null;
  if (!selEv) lastSel.current = null;

  const save = (e: NutriEvent, list: Pick[]) => setNutriEdit(p.id, e.id, list);
  const lenOf = (id: string) => legOf(id)?.len ?? D;
  const addSlot = (leg: LegSpan | null) => {
    const k = leg?.k ?? null;
    const from = leg ? leg.from : 0, len = leg ? leg.len : D;
    const taken = slots.filter((e) => e.items.length > 0 && slotLeg(e.id) === k).map((e) => e.atMin);
    const rel = suggestSlotMin(taken, from, from + len) - from;
    let m = Math.max(5, Math.min(len - 5, rel));
    while (slots.some((e) => e.id === slotId(m, k) && e.items.length > 0) && m < len - 5) m += 5;
    const id = slotId(m, k);
    setNutriEdit(p.id, id, slots.find((e) => e.id === id)?.items.length ? asPicks(slots.find((e) => e.id === id)!) : []);
    setSel(id);
  };
  const moveSlot = (e: NutriEvent, minute: number) => {
    const len = lenOf(e.id);
    const m = Math.min(len - 5, Math.max(5, Math.round(minute)));
    const id = slotId(m, slotLeg(e.id));
    if (id === e.id) return;
    const there = slots.find((x) => x.id === id);
    const merged = asPicks(e);
    for (const x of there ? asPicks(there) : []) { const ex = merged.find((y) => y.foodId === x.foodId); if (ex) ex.qty = r3(ex.qty + x.qty); else merged.push(x); }
    setNutriEdits(p.id, { [e.id]: [], [id]: merged });
    setSel(id);
  };
  // − / + : la prise saute par-dessus une prise voisine au lieu de l'embarquer ; la fusion se fait seulement en la posant dessus au doigt
  const stepSlot = (e: NutriEvent, dir: 1 | -1) => {
    const len = lenOf(e.id), k = slotLeg(e.id);
    let m = slotMinute(e.id) + dir * 5;
    while (m >= 5 && m <= len - 5 && slots.some((x) => x.id !== e.id && x.items.length > 0 && x.id === slotId(m, k))) m += dir * 5;
    if (m < 5 || m > len - 5) return;
    moveSlot(e, m);
  };
  const removeSlot = (e: NutriEvent) => { setNutriEdit(p.id, e.id, []); setSel(null); };

  const phaseChecks = (ph: Tab) => [...checks.filter((c) => c.phase === ph), ...(ph === 'during' && fluidCheck ? [fluidCheck] : [])];
  const mealEvents = (ph: Tab) => plan.events.filter((e) => e.phase === ph && (ro ? e.items.length > 0 || !!e.text : e.id === 'b-meal' || e.id === 'a-prot' || e.id === 'a-meal' || e.id === 'a-fast') && !(ph === 'during'));
  const canSlot = p.discipline !== 'STRENGTH' && D >= 20 && (legs.length === 0 || legs.some((l) => l.disc !== 'SWIM'));
  const slotLegs = legs.filter((l) => l.disc !== 'SWIM' && l.disc !== 'STRENGTH');

  const body = (
  <div className="stack" style={{ gap: 'var(--space-12)', paddingBottom: ro ? 0 : 'var(--space-16)' }}>
    {phases.length > 1 && <Segmented<Tab> label={$t("Moment")} value={now} onChange={(v) => { setTab(v); setSel(null); }} options={phases.map((ph) => [ph, ph === 'before' ? $t("Avant") : ph === 'during' ? $t("Pendant") : $t("Après")] as [Tab, string])} />}

    {now !== 'during' && (
    <div className="stack" style={{ gap: 'var(--space-8)', padding: 'var(--space-12)', borderRadius: 'var(--radius-12)', background: 'var(--bg-grey-minimal)' }}>
      {phaseChecks(now).length === 0 && <span className="t-caption c-moderate">{$t("Rien à contrôler pour cette séance.")}</span>}
      {phaseChecks(now).map((c) => <Gauge key={c.key} c={c} />)}
    </div>
    )}

    {now === 'during' && (
      <>
        {canSlot && (ro ? shown.length > 0 : true) && (
          <div className="stack" style={{ gap: 'var(--space-8)' }}>
            <IntakeLine plan={plan} slots={shown} legs={legs.length > 1 ? legs : []} sel={sel} onSel={setSel} byId={byId} onMove={ro ? undefined : (id, abs) => { const ev = slots.find((x) => x.id === id); if (ev) moveSlot(ev, abs - (legOf(id)?.from ?? 0)); }} />
            {!ro && <div className="row wrap" style={{ gap: 'var(--space-8)' }}>
              {slotLegs.length > 1
                ? slotLegs.map((l) => <button key={String(l.k)} type="button" className="btn btn-secondary" style={{ height: 40 }} onClick={() => addSlot(l)}><Icon name="plus" size={18} />{$t("Prise")} · {l.disc ? DISCIPLINE_LABEL[l.disc] : ''}</button>)
                : <button type="button" className="btn btn-secondary" style={{ height: 40 }} onClick={() => addSlot(slotLegs[0] ?? null)}><Icon name="plus" size={18} />{$t("Ajouter une prise")}</button>}
            </div>}
          </div>
        )}
        {ro && shown.length > 0 && (
          <div className="ned-card" style={{ borderColor: PHASE_FG.during }}>
            {shown.map((e) => (
              <div key={e.id} className="stack" style={{ gap: 'var(--space-6)', paddingBottom: 'var(--space-6)', borderBottom: '1px dashed var(--border-minimal)', ...(sel === e.id ? { background: 'color-mix(in srgb, var(--d-STRENGTH) 10%, transparent)', borderRadius: 8 } : {}) }}>
                <span className="row t-caption-strong c-neutral" style={{ gap: 6 }}><Icon name="clock" size={16} />{e.leg ? DISCIPLINE_LABEL[e.leg] + ' · ' : ''}{leadText(e.atMin)}</span>
                {e.items.map((x) => <ItemRow key={x.foodId} x={x} f={byId.get(x.foodId)} />)}
              </div>
            ))}
          </div>
        )}
        {!ro && selEv && (
          <div className="ned-card" style={{ borderColor: PHASE_FG.during }} ref={(el: HTMLDivElement | null) => { if (el && lastSel.current !== selEv.id) { lastSel.current = selEv.id; el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } }}>
            <div className="between" style={{ gap: 8 }}>
              <span className="t-strong">{selEv.leg ? DISCIPLINE_LABEL[selEv.leg] + ' · ' : ''}{$t("Prise")}</span>
              <button type="button" className="icon-btn neutral" aria-label={$t("Retirer")} onClick={() => removeSlot(selEv)}><Icon name="trash" size={20} /></button>
            </div>
            <div className="row" style={{ gap: 'var(--space-8)', flexWrap: 'nowrap' }}>
              <Icon name="clock" size={18} />
              <button type="button" className="icon-btn" aria-label={$t("Plus tôt")} onClick={() => stepSlot(selEv, -1)}><Icon name="minus" size={20} /></button>
              <div style={{ flex: 1, minWidth: 0 }}><IntField label={$t("Minutes depuis le départ")} unit="min" value={slotMinute(selEv.id)} onChange={(v) => v !== null && moveSlot(selEv, v)} min={5} max={Math.max(5, lenOf(selEv.id) - 5)} /></div>
              <button type="button" className="icon-btn" aria-label={$t("Plus tard")} onClick={() => stepSlot(selEv, 1)}><Icon name="plus" size={20} /></button>
            </div>
            <EventItems key={selEv.id} e={selEv} bank={bank} byId={byId} cats={SLOT_CATS} save={(l) => save(selEv, l)} open={selEv.items.length === 0} />
          </div>
        )}
        <div className="stack" style={{ gap: 'var(--space-8)', padding: 'var(--space-12)', borderRadius: 'var(--radius-12)', background: 'var(--bg-grey-minimal)' }}>
          {phaseChecks('during').map((c) => <Gauge key={c.key} c={c} />)}
        </div>
        {drinks.map((e) => (
          <div key={e.id} className="ned-card" style={{ borderColor: PHASE_FG.during }}>
            <span className="t-strong">{e.leg ? DISCIPLINE_LABEL[e.leg] + ' · ' : ''}{$t("Boisson")} · {$t("par heure")}</span>
            <EventItems e={e} bank={bank} byId={byId} cats={DRINK_CATS} save={(l) => save(e, l)} ro={ro} />
          </div>
        ))}
      </>
    )}

    {now !== 'during' && mealEvents(now).map((e) => (
      <div key={e.id} className="ned-card" style={{ borderColor: PHASE_FG[now] }}>
        <div className="between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="t-strong">{e.title}{e.times ? ' · ' + $t("{0} fois", { 0: e.times }) : ''}</span>
          <div className="row" style={{ gap: 'var(--space-8)' }}>
            {(e.id === 'b-meal' || e.id === 'a-meal' || e.id === 'a-prot' || (ro && e.id !== 'a-fast')) && <MealTime e={e} D={D} onChange={ro ? undefined : (m) => setNutriTime(p.id, e.id, m)} />}
            {ro && onBell && e.bell && native.isApp() && <button type="button" className="icon-btn" aria-pressed={!!bells?.[e.bell]} aria-label={bells?.[e.bell] ? $t("Rappel programmé : modifier") : $t("Me notifier")} onClick={() => onBell(e)} style={bells?.[e.bell] ? { color: 'var(--warning)' } : undefined}><Icon name="bell" size={22} /></button>}
          </div>
        </div>
        <EventItems e={e} bank={bank} byId={byId} cats={now === 'before' ? ['before', 'sugar', 'fruit'] : ['after', 'before', 'sugar', 'fruit', 'drink']} save={(l) => save(e, l)} ro={ro} />
      </div>
    ))}
    {now !== 'during' && mealEvents(now).length === 0 && <span className="t-caption c-moderate">{$t("Rien à prévoir à ce moment.")}</span>}
  </div>
  );
  if (ro || !sh) return body;
  return (
    <Sheet title={$t("Adapter l’alimentation")} onClose={sh.hide} full head={<span className="t-caption c-moderate">{DISCIPLINE_LABEL[p.discipline]} · {duration(D * 60)}</span>}
      footer={<div className="row wrap" style={{ gap: 'var(--space-8)' }}>
        <button type="button" className="btn btn-primary grow" onClick={sh.hide}>{$t("Terminé")}</button>
        {hasEdits && <button type="button" className="btn btn-secondary" onClick={() => { setNutriEdit(p.id, null, null); setSel(null); showToast($t("Retour au calcul")); }}>{$t("Revenir au calcul")}</button>}
      </div>}>
      {body}
    </Sheet>
  );
}

/** La fenêtre « Adapter l’alimentation ». */
export function NutritionEditor({ p, sh }: { p: PlannedSession; sh: ReturnType<typeof useLocalSheet> }) { return <Panel p={p} sh={sh} />; }

/** Même présentation que l’éditeur, sans les boutons de réglage : onglets, jauges, frise des prises, aliments et quantités. */
export function NutritionView({ p, onBell, bells }: { p: PlannedSession; onBell?: (e: NutriEvent) => void; bells?: Record<string, unknown> }) { return <Panel p={p} ro onBell={onBell} bells={bells} />; }
