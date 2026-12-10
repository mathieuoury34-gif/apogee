// Composants partagés (planche Système de PEAnalyze, adaptés à Apogée)
import { createPortal } from 'react-dom';
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { $t } from '../i18n';
import { Icon, Logo } from './icons';
import { back, closeSheet, navigate, tabOf, useRoute, type Tab } from './router';
import { usePrefs } from '../data/store';
import { useSync } from '../data/sync';
import { native } from '../native/bridge';
import { runHealthSync, useHealth } from '../native/healthSync';
import { dateTimeFr, dayTitle, MONTHS_TITLE, DISCIPLINE_ICON, dvar } from './format';
import type { Discipline } from '../domain/types';
import { SPORT_GROUPS, SUB_SPORTS, subSportOf } from '../domain/subsports';

// ------------------------------------------------------------------ mesure
export function useWidth<T extends HTMLElement>(fallback = 326): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = () => setW(Math.max(200, Math.round(el.getBoundingClientRect().width)));
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export function useScrolled(threshold = 20): boolean {
  const [s, setS] = useState(false);
  useEffect(() => {
    let raf = 0;
    const on = () => { raf = 0; setS(window.scrollY >= threshold); };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(on); };
    on();
    window.addEventListener('scroll', schedule, { passive: true });
    return () => { window.removeEventListener('scroll', schedule); if (raf) cancelAnimationFrame(raf); };
  }, [threshold]);
  return s;
}

// ------------------------------------------------------------------ en-têtes
export function useUpdatedText(): string {
  const prefs = usePrefs();
  const sync = useSync();
  if (native.hasHealth() && prefs.healthLastRun) return $t('Montre lue le {d}', { d: dateTimeFr(prefs.healthLastRun) });
  if (sync.user && sync.lastSync) return $t('Synchronisé le {d}', { d: dateTimeFr(sync.lastSync) });
  if (sync.user) return $t('Synchronisation…');
  return $t('Données enregistrées sur cet appareil');
}

/** `brand` : sur téléphone le titre est remplacé par le logo et le mot « apogée » (l'ordinateur les a déjà dans la barre latérale). */
export function AppHeader({ title, brand }: { title: string; brand?: boolean }) {
  const compact = useScrolled();
  const updated = useUpdatedText();
  const health = useHealth();
  const sync = useSync();
  const busy = health.running || sync.state === 'syncing';
  const showRefresh = native.hasHealth();
  return (
    <header className={'app-header' + (compact ? ' compact' : '')} data-component="AppHeader">
      <div className="bar">
        <div className={'titles' + (brand ? ' brand' : '')}>
          {brand ? <h1 aria-label={title}><span className="mobile-only"><Logo size={25} /></span><span className="desktop-only">{title}</span></h1> : <h1>{title}</h1>}
          {!brand && <span className="updated">{updated}</span>}
        </div>
        <div className="actions">
          {showRefresh && (
            <button type="button" className={'icon-btn' + (busy ? ' spin' : '')} aria-label={$t('Lire la montre (Health Connect)')} onClick={() => { runHealthSync().then((r) => r && showToast(r.inserted || r.updated ? $t('{n} séance(s) nouvelle(s) ou complétée(s)', { n: r.inserted + r.updated }) : $t('Rien de nouveau sur la montre'))); }} disabled={busy}>
              <Icon name="refresh" />
            </button>
          )}
          {!showRefresh && sync.state === 'syncing' && <span className="icon-btn spin neutral" aria-label={$t('Synchronisation')}><Icon name="cloud" /></span>}
          <a href="#/parametres" className="icon-btn" aria-label={$t('Paramètres')} onClick={(e) => { e.preventDefault(); navigate('/parametres'); }}>
            <Icon name="settings" />
          </a>
        </div>
      </div>
    </header>
  );
}

export function SubHeader({ title, fallback, close, bordered, right }: { title: string; fallback: string; close?: boolean; bordered?: boolean; right?: ReactNode }) {
  return (
    <header className={'sub-header' + (bordered ? ' bordered' : '')}>
      <div className="bar">
        <button type="button" className={'icon-btn' + (close ? ' neutral' : '')} aria-label={close ? $t('Fermer sans enregistrer') : $t('Retour')} onClick={() => back(fallback)}>
          <Icon name={close ? 'close' : 'back'} />
        </button>
        <h1>{title}</h1>
        {right || <span />}
      </div>
    </header>
  );
}

/** Bandeau d'erreur : synchronisation cloud ou lecture de la montre (T0-02). */
export function ErrorBanner() {
  const sync = useSync();
  const health = useHealth();
  const msg = health.error ? $t('Lecture de la montre impossible : {e}', { e: health.error }) : sync.state === 'error' ? sync.error : '';
  if (!msg) return null;
  return (
    <div role="alert" className="banner-error">
      <Icon name="alert" size={20} />
      <span>{msg}</span>
      <button type="button" onClick={() => navigate('/parametres')}>{$t('Paramètres')}</button>
    </div>
  );
}

// ------------------------------------------------------------------ sous-navigation
export function SubNav({ items, label, children, bordered }: { items: { to: string; label: string }[]; label: string; children?: ReactNode; bordered?: boolean }) {
  const route = useRoute();
  return (
    <div className={'subnav' + (bordered ? ' bordered' : '')}>
      <nav aria-label={label} className="seg" data-component="SegmentedControl">
        {items.map((it) => (
          <a key={it.to} href={'#' + it.to} aria-current={route.path === it.to ? 'page' : undefined}
            onClick={(e) => { e.preventDefault(); if (route.path !== it.to) navigate(it.to, { replace: true }); }}>
            {it.label}
          </a>
        ))}
      </nav>
      {children}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="seg" data-component="SegmentedControl">
      {options.map(([id, l]) => (
        <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}>{l}</button>
      ))}
    </div>
  );
}

export function ChipGroup<T extends string>({ value, options, onChange, label, className }: { value: T; options: [T, ReactNode][]; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <div role="group" aria-label={label} className={className ?? 'row wrap'} style={className ? undefined : { gap: 'var(--space-6)' }}>
      {options.map(([id, l]) => (
        <button key={id} type="button" className="chip" aria-pressed={value === id} onClick={() => onChange(id)}>{l}</button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ navigation principale
const TABS: { id: Exclude<Tab, 'none'>; label: string; to: string }[] = [
  { id: 'accueil', label: $t("Accueil"), to: '/accueil' },
  { id: 'calendrier', label: $t("Calendrier"), to: '/calendrier' },
  { id: 'seances', label: $t("Séances"), to: '/seances' },
  { id: 'progression', label: $t("Progression"), to: '/progression' },
  { id: 'coach', label: $t("Coach"), to: '/coach' },
];

export function TabBar() {
  const route = useRoute();
  const active = tabOf(route.path);
  const go = (to: string) => (e: React.MouseEvent) => { e.preventDefault(); if (route.path !== to) navigate(to); };
  return (
    <>
      <nav aria-label={$t('Navigation principale')} className="tabbar" data-component="TabBar">
        {TABS.map((t) => (
          <a key={t.id} href={'#' + t.to} aria-current={active === t.id ? 'page' : undefined} onClick={go(t.to)}>
            <span className="pill"><Icon name={t.id} /></span>
            {$t(t.label)}
          </a>
        ))}
      </nav>
      <aside className="sidenav" aria-label={$t('Navigation principale')}>
        <Logo size={20} />
        <nav>
          {TABS.map((t) => (
            <a key={t.id} href={'#' + t.to} aria-current={active === t.id ? 'page' : undefined} onClick={go(t.to)}>
              <Icon name={t.id} />{$t(t.label)}
            </a>
          ))}
          <a href="#/parametres" aria-current={route.path.startsWith('/parametres') ? 'page' : undefined} onClick={go('/parametres')}>
            <Icon name="settings" />{$t('Paramètres')}
          </a>
        </nav>
        <SyncFoot />
      </aside>
    </>
  );
}

function SyncFoot() {
  const updated = useUpdatedText();
  return <div className="foot">{updated}</div>;
}

export function Fab({ onClick, label = $t('Ajouter une séance') }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" className="fab" aria-label={label} onClick={onClick} data-component="Button.fab">
      <Icon name="plus" />
    </button>
  );
}

// ------------------------------------------------------------------ feuilles
/** Les gestes dans une feuille ne doivent pas remonter à l'écran dessous (un balayage dans le calendrier de la feuille changeait la semaine de l'écran). */
const stopTouch = (e: { stopPropagation(): void }) => e.stopPropagation();

export function Sheet({ title, children, footer, full, onClose = closeSheet, head }: { title: string; children: ReactNode; footer?: ReactNode; full?: boolean; onClose?: () => void; head?: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current(); };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; prev?.focus?.(); };
  }, []);
  return (
    <>
      <div className="overlay" onClick={onClose} onTouchStart={stopTouch} onTouchEnd={stopTouch} aria-hidden="true" />
      <section ref={ref} onTouchStart={stopTouch} onTouchEnd={stopTouch} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={'sheet' + (full ? ' full' : '')} data-component={full ? 'BottomSheet.full' : 'BottomSheet'} style={{ outline: 'none' }}>
        <span className="handle" aria-hidden="true" />
        <div className="sheet-head" style={full ? { borderBottom: '1px solid var(--divider-minimal)' } : undefined}>
          <div className="between">
            <h2 className="t-h2">{title}</h2>
            <button type="button" className="icon-btn neutral" aria-label={$t('Fermer')} onClick={onClose} style={{ marginRight: 'calc(-1 * var(--space-10))' }}>
              <Icon name="close" />
            </button>
          </div>
          {head}
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </section>
    </>
  );
}

// ------------------------------------------------------------------ toasts
interface ToastState { id: number; text: string; undo?: () => void; error?: boolean }
let toast: ToastState | null = null;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
const toastListeners = new Set<() => void>();
export function showToast(text: string, opts: { undo?: () => void; error?: boolean } = {}) {
  toast = { id: Date.now(), text, ...opts };
  toastListeners.forEach((l) => l());
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast = null; toastListeners.forEach((l) => l()); }, opts.undo ? 6000 : 3500);
}
export function ToastHost() {
  const t = useSyncExternalStore((l) => { toastListeners.add(l); return () => toastListeners.delete(l); }, () => toast);
  if (!t) return null;
  return (
    <div role="status" className={'toast' + (t.error ? ' error' : '')} key={t.id} data-component="Toast">
      <Icon name={t.error ? 'alert' : 'success'} />
      <span className="t-strong">{t.text}</span>
      {t.undo ? <button type="button" onClick={() => { t.undo!(); toast = null; toastListeners.forEach((l) => l()); }}>{$t('Annuler')}</button> : <span />}
    </div>
  );
}

// ------------------------------------------------------------------ petits éléments
/** Pastille ronde de discipline (icône dans un disque teinté). */
export function DiscIcon({ d, size = 40, style, sub }: { d: Discipline; size?: number; style?: React.CSSProperties; sub?: string | null }) {
  const ss = d === 'OTHER' ? subSportOf(sub) : null;
  return (
    <span className="disc-icon" style={{ width: size, height: size, background: `var(--d-${d}-bg)`, color: dvar(d), ...style }} aria-hidden="true">
      <Icon name={ss ? ss.icon : DISCIPLINE_ICON[d]} size={Math.round(size * 0.5)} />
    </span>
  );
}

/** Banque de pictogrammes pour les séances « Autre » : touche un pictogramme pour le choisir, touche-le encore (ou « Générique ») pour revenir au pictogramme par défaut. */
export function SportPicker({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  return (
    <div className="sport-picker" role="group" aria-label={$t("Pictogramme de l’activité")}>
      <button type="button" className="sport-btn" aria-pressed={!value} onClick={() => onChange(null)}><Icon name="other" size={26} /><span>{$t("Générique")}</span></button>
      {SPORT_GROUPS.map((g) => (
        <div key={g.id} className="sport-group">
          <span className="overline">{g.label}</span>
          <div className="sport-grid">
            {SUB_SPORTS.filter((x) => x.group === g.id).map((x) => (
              <button key={x.id} type="button" className="sport-btn" aria-pressed={value === x.id} onClick={() => onChange(value === x.id ? null : x.id)}>
                <Icon name={x.icon} size={26} /><span>{x.label}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function DiscDot({ d, size = 10 }: { d: Discipline; size?: number }) {
  return <span className="dot" style={{ width: size, height: size, background: dvar(d) }} />;
}

export function Switch({ checked, onChange, labelledBy, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; labelledBy?: string; label?: string; disabled?: boolean }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-labelledby={labelledBy} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} data-component="Toggle" />;
}

/** Préférence d'affichage « inclure Autre » dans les volumes (éteinte par défaut), partagée entre Séances › Statistiques et Progression. */
const OTHER_KEY = 'apogee:withOther';
const otherListeners = new Set<() => void>();
const readOther = () => { try { return localStorage.getItem(OTHER_KEY) === '1'; } catch { return false; } };
let withOther = readOther();
export function useWithOther(): [boolean, (v: boolean) => void] {
  const v = useSyncExternalStore((l) => { otherListeners.add(l); return () => otherListeners.delete(l); }, () => withOther);
  return [v, (x: boolean) => { withOther = x; try { localStorage.setItem(OTHER_KEY, x ? '1' : '0'); } catch { /* sans stockage : valable pour la session */ } otherListeners.forEach((l) => l()); }];
}
export function OtherToggle() {
  const [on, set] = useWithOther();
  return (
    <label className="row other-toggle" style={{ gap: 'var(--space-8)', justifyContent: 'space-between' }}>
      <span className="t-caption c-neutral" id="other-lbl">{$t("Inclure « Autre » (randonnée, kayak…)")}</span>
      <Switch checked={on} onChange={set} labelledBy="other-lbl" />
    </label>
  );
}

export function Empty({ icon = 'inbox', title, text, action }: { icon?: string; title: string; text: string; action?: ReactNode }) {
  return (
    <div className="empty" data-component="EmptyState">
      <span className="empty-icon"><Icon name={icon} size={40} /></span>
      <h2 className="t-h3">{title}</h2>
      <p className="c-neutral">{text}</p>
      {action}
    </div>
  );
}

/** Balayage horizontal : à gauche = suivant, à droite = précédent. Ignore les gestes surtout verticaux (défilement). */
export function useSwipe(onNext: () => void, onPrev: () => void) {
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  return {
    onTouchStart: (e: React.TouchEvent) => { const t = e.touches[0]; start.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, t: Date.now() } : null; },
    onTouchEnd: (e: React.TouchEvent) => {
      const s0 = start.current; start.current = null;
      if (!s0) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - s0.x, dy = t.clientY - s0.y;
      if (Math.abs(dx) < 55 || Math.abs(dy) > Math.abs(dx) * 0.6 || Date.now() - s0.t > 700) return;
      if (dx < 0) onNext(); else onPrev();
    },
  };
}

/**
 * Calendrier (DatePicker) : petite fenêtre centrée au-dessus de l'écran, comme les roulettes (Annuler / OK).
 * Le jour touché est seulement présélectionné ; `onChange` n'est appelé qu'avec OK, `onClose` pour Annuler ou toucher à côté.
 * Toujours 6 semaines affichées : la fenêtre garde la même hauteur d'un mois à l'autre.
 */
export function DatePicker({ value, onChange, onClose, label = $t('Date'), max }: { value: string; onChange: (iso: string) => void; onClose: () => void; label?: string; /** Dernier jour choisissable (les suivants sont grisés). */ max?: string }) {
  const [draft, setDraft] = useState(value);
  const [view, setView] = useState(value.slice(0, 7));
  const y = +view.slice(0, 4), m = +view.slice(5, 7);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const offset = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const MONTHS = MONTHS_TITLE;
  const shift = (k: number) => { let mm = m + k, yy = y; if (mm < 1) { mm = 12; yy--; } if (mm > 12) { mm = 1; yy++; } setView(yy + '-' + String(mm).padStart(2, '0')); };
  const today = new Date().toISOString().slice(0, 10);
  const swipe = useSwipe(() => shift(1), () => shift(-1));
  return (
    <Popup title={label} onClose={onClose} onOk={() => onChange(draft)}>
      <div className="datepicker" data-component="DatePicker" {...swipe}>
        <div className="head">
          <span className="t-h2">{dayTitle(draft)} {draft.slice(0, 4)}</span>
        </div>
        <div className="body">
          <div className="month">
            <button type="button" className="icon-btn" aria-label={$t('Mois précédent')} onClick={() => shift(-1)}><Icon name="back" size={20} /></button>
            <span>{MONTHS[m - 1]} {y}</span>
            <button type="button" className="icon-btn" aria-label={$t('Mois suivant')} onClick={() => shift(1)}><Icon name="next" size={20} /></button>
          </div>
          <div className="grid">
            {$t('L,M,M,J,V,S,D').split(',').map((d, i) => <span key={i}>{d}</span>)}
            {Array.from({ length: offset }, (_, i) => <button key={'b' + i} type="button" disabled tabIndex={-1} />)}
            {Array.from({ length: days }, (_, i) => {
              const iso = view + '-' + String(i + 1).padStart(2, '0');
              const out = !!max && iso > max;
              return (
                <button key={iso} type="button" disabled={out} aria-pressed={iso === draft} className={(iso === today ? 'today' : '') + (out ? ' out' : '') || undefined} onClick={() => setDraft(iso)}>{i + 1}</button>
              );
            })}
            {Array.from({ length: Math.max(0, 42 - offset - days) }, (_, i) => <button key={'a' + i} type="button" disabled tabIndex={-1} />)}
          </div>
        </div>
      </div>
    </Popup>
  );
}

/** Champ date commun : appuyer ouvre le calendrier (mois qu'on fait glisser) ; sans l'ouvrir, on glisse le doigt sur le champ (ou les flèches) pour changer de jour. */
export function DateField({ value, onChange, label, max, min, pickerLabel }: { value: string; onChange: (iso: string) => void; label: string; max?: string; min?: string; pickerLabel?: string }) {
  const [open, setOpen] = useState(false);
  const step = (k: number) => {
    const d = new Date(value + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + k);
    const v = d.toISOString().slice(0, 10);
    if ((max && v > max) || (min && v < min)) return;
    onChange(v);
  };
  const swipe = useSwipe(() => step(1), () => step(-1));
  return (
    <div className="field" data-component="DateField">
      <span className="lbl">{label}</span>
      <div className="row" style={{ gap: 'var(--space-4)', alignItems: 'stretch' }}>
        <button type="button" className="icon-btn" aria-label={$t("Jour précédent")} disabled={!!min && value <= min} onClick={() => step(-1)}><Icon name="back" size={20} /></button>
        <button type="button" className="select-btn" style={{ flex: 1, gridTemplateColumns: '1fr 20px', touchAction: 'pan-y' }} aria-expanded={open} onClick={() => setOpen(!open)} {...swipe}>
          <span>{dayTitle(value)} {value.slice(0, 4)}</span><Icon name="calendar" size={20} style={{ color: 'var(--primary-fg)' }} />
        </button>
        <button type="button" className="icon-btn" aria-label={$t("Jour suivant")} disabled={!!max && value >= max} onClick={() => step(1)}><Icon name="next" size={20} /></button>
      </div>
      {open && <DatePicker value={value} label={pickerLabel ?? label} max={max} onChange={(v) => { onChange(v); setOpen(false); }} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function Hero({ label, value, chip, children, className = '' }: { label: string; value: string; chip?: string; children?: ReactNode; className?: string }) {
  return (
    <section aria-label={label} className={'hero ' + className} data-component="Card.hero">
      <div className="stack-4">
        <span className="overline">{label}</span>
        <span className="t-display">{value}</span>
        {chip && <span className="row"><span className="chip-reverse">{chip}</span></span>}
      </div>
      {children}
    </section>
  );
}

// ------------------------------------------------------------------ durée « qui roule » (comme sur la montre)
const WHEEL_ITEM = 40;
export const wheelRange = (min: number, max: number, step = 1): number[] => Array.from({ length: Math.floor((max - min) / step + 1e-9) + 1 }, (_, i) => Math.round((min + i * step) * 1000) / 1000);
/** Liste de la colonne : la valeur actuelle y figure toujours (même hors pas), pour qu'ouvrir la roulette ne change rien. */
const withValue = (items: number[], v: number): number[] => (items.includes(v) ? items : [...items, v].sort((x, y) => x - y));

export function WheelColumn({ items, value, onChange, unit, label, fmt }: { items: number[]; value: number; onChange: (v: number) => void; unit: string; label: string; fmt?: (v: number) => string }) {
  const list = withValue(items, value);
  const idx = Math.max(0, list.indexOf(value));
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && Math.abs(el.scrollTop - idx * WHEEL_ITEM) > 2) el.scrollTop = idx * WHEEL_ITEM;
  }, [idx]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const settle = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      const i = Math.min(list.length - 1, Math.max(0, Math.round(el.scrollTop / WHEEL_ITEM)));
      if (i !== idx) onChange(list[i]);
    }, 90);
  };
  const go = (i: number) => ref.current?.scrollTo({ top: Math.min(list.length - 1, Math.max(0, i)) * WHEEL_ITEM, behavior: 'smooth' });
  return (
    <div className="wheel-col">
      <div ref={ref} className="wheel-list" role="spinbutton" tabIndex={0} aria-label={label} aria-valuemin={list[0]} aria-valuemax={list[list.length - 1]} aria-valuenow={value}
        onScroll={settle}
        onKeyDown={(e) => { if (e.key === 'ArrowUp') { e.preventDefault(); onChange(list[Math.max(0, idx - 1)]); } else if (e.key === 'ArrowDown') { e.preventDefault(); onChange(list[Math.min(list.length - 1, idx + 1)]); } }}>
        {list.map((v, i) => (
          <div key={v} className={'wheel-item' + (i === idx ? ' on' : '')} onClick={() => go(i)} aria-hidden="true">{fmt ? fmt(v) : String(v).padStart(2, '0')}</div>
        ))}
      </div>
      {unit && <span className="wheel-unit">{unit}</span>}
    </div>
  );
}

/** Une colonne d'entiers (répétitions, zone, RPE, FC, %…). */
export function IntWheel({ value, onChange, label, min, max, step = 1, unit = '', pad = 1 }: { value: number; onChange: (v: number) => void; label: string; min: number; max: number; step?: number; unit?: string; pad?: number }) {
  return (
    <div className="wheel" role="group" aria-label={label}>
      <WheelColumn items={wheelRange(min, max, step)} value={Math.round(value)} unit={unit} label={label} fmt={(v) => String(v).padStart(pad, '0')} onChange={onChange} />
    </div>
  );
}

/**
 * Deux colonnes : la valeur vaut haut × base + bas (km et mètres, min et secondes, centaines et dizaines de watts, unités et dixièmes…).
 * `lowStep` : pas de la colonne du bas.
 */
export function SplitWheel({ value, onChange, label, base, hiMax, hiUnit = '', loUnit = '', loStep = 1, loPad = 2, hiPad = 1 }: { value: number; onChange: (v: number) => void; label: string; base: number; hiMax: number; hiUnit?: string; loUnit?: string; loStep?: number; loPad?: number; hiPad?: number }) {
  const v = Math.max(0, Math.round(value));
  const hi = Math.floor(v / base), lo = v % base;
  return (
    <div className="wheel" role="group" aria-label={label}>
      <WheelColumn items={wheelRange(0, hiMax)} value={hi} unit={hiUnit} label={label + ' · ' + (hiUnit || '1')} fmt={(x) => String(x).padStart(hiPad, '0')} onChange={(x) => onChange(x * base + lo)} />
      <WheelColumn items={wheelRange(0, base - 1, loStep)} value={lo} unit={loUnit} label={label + ' · ' + (loUnit || '2')} fmt={(x) => String(x).padStart(loPad, '0')} onChange={(x) => onChange(hi * base + x)} />
    </div>
  );
}

/** Mètres au mètre près (dénivelé) : « 1 | 25 » pour 125 m (centaines, puis 00–99), pour ne pas avoir 9 000 lignes à faire défiler. */
export function MeterWheel({ value, onChange, label, max = 9000, unit = 'm' }: { value: number; onChange: (v: number) => void; label: string; max?: number; unit?: string }) {
  const v = Math.min(max, Math.max(0, Math.round(value)));
  const hi = Math.floor(v / 100), lo = v % 100;
  return (
    <div className="wheel" role="group" aria-label={label}>
      <WheelColumn items={wheelRange(0, Math.floor(max / 100))} value={hi} unit="" label={label + ' · 100'} fmt={(x) => String(x)} onChange={(x) => onChange(Math.min(max, x * 100 + lo))} />
      <WheelColumn items={wheelRange(0, 99)} value={lo} unit={unit} label={label + ' · 1'} fmt={(x) => String(x).padStart(2, '0')} onChange={(x) => onChange(Math.min(max, hi * 100 + x))} />
    </div>
  );
}

/**
 * Distance en mètres : km | centaines | 00–99 (« 0 km · 1 · 25 m » pour 125 m). `loStep` : pas des deux derniers chiffres
 * (5 en course et vélo, 25 en natation) ; à 100 ou plus, une seule colonne de centaines de mètres.
 */
export function DistWheel({ value, onChange, label, hiMax = 99, loStep = 5 }: { value: number; onChange: (v: number) => void; label: string; hiMax?: number; loStep?: number }) {
  const v = Math.max(0, Math.round(value));
  if (loStep >= 100) return <SplitWheel value={v} onChange={onChange} label={label} base={1000} hiMax={hiMax} hiUnit="km" loUnit="m" loStep={loStep} loPad={1} />;
  const km = Math.floor(v / 1000), c = Math.floor((v % 1000) / 100), lo = v % 100;
  return (
    <div className="wheel" role="group" aria-label={label}>
      <WheelColumn items={wheelRange(0, hiMax)} value={km} unit="km" label={label + ' · km'} fmt={(x) => String(x)} onChange={(x) => onChange(x * 1000 + c * 100 + lo)} />
      <WheelColumn items={wheelRange(0, 9)} value={c} unit="" label={label + ' · 100'} fmt={(x) => String(x)} onChange={(x) => onChange(km * 1000 + x * 100 + lo)} />
      <WheelColumn items={wheelRange(0, 99, loStep)} value={lo} unit="m" label={label + ' · 1'} fmt={(x) => String(x).padStart(2, '0')} onChange={(x) => onChange(km * 1000 + c * 100 + x)} />
    </div>
  );
}

/** Heures / minutes / secondes à faire rouler du doigt (ou à la molette, ou aux flèches). Valeur en secondes. */
export function DurationWheel({ value, onChange, label, hours = true, seconds = true }: { value: number; onChange: (sec: number) => void; label: string; hours?: boolean; seconds?: boolean }) {
  const v = Math.max(0, Math.round(value));
  const h = Math.min(23, Math.floor(v / 3600)), m = Math.floor((v % 3600) / 60), s = v % 60;
  const set = (nh: number, nm: number, ns: number) => onChange(nh * 3600 + nm * 60 + ns);
  return (
    <div className="wheel" role="group" aria-label={label}>
      {hours && <WheelColumn items={wheelRange(0, 23)} value={h} unit="h" label={$t("Heures")} onChange={(x) => set(x, m, s)} />}
      <WheelColumn items={wheelRange(0, 59)} value={m} unit="min" label={$t("Minutes")} onChange={(x) => set(h, x, s)} />
      {seconds && <WheelColumn items={wheelRange(0, 59)} value={s} unit="s" label={$t("Secondes")} onChange={(x) => set(h, m, x)} />}
    </div>
  );
}

// ------------------------------------------------------------------ valeur choisie à la roulette, dans une fenêtre pop-up
/** Petite fenêtre centrée (au-dessus d'une feuille éventuelle) : un titre, un contenu, Annuler / OK et, si besoin, Effacer. */
export function Popup({ title, children, onClose, onOk, onClear }: { title: string; children: ReactNode; onClose: () => void; onOk: () => void; onClear?: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); close.current(); } };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); prev?.focus?.(); };
  }, []);
  return createPortal(
    <>
      <div className="overlay pop-overlay" onClick={onClose} onTouchStart={stopTouch} onTouchEnd={stopTouch} aria-hidden="true" />
      <section ref={ref} className="popup" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onTouchStart={stopTouch} onTouchEnd={stopTouch} style={{ outline: 'none' }}>
        <h2 className="t-h3">{title}</h2>
        <div className="popup-body">{children}</div>
        <div className="popup-foot">
          {onClear && <button type="button" className="btn btn-tertiary" onClick={onClear}>{$t("Effacer")}</button>}
          <span className="grow" />
          <button type="button" className="btn btn-secondary" onClick={onClose}>{$t("Annuler")}</button>
          <button type="button" className="btn btn-primary" onClick={onOk}>{$t("OK")}</button>
        </div>
      </section>
    </>,
    document.body,
  );
}

/**
 * Case qui affiche la valeur ; un appui ouvre la fenêtre avec la roulette (`wheel`), « OK » valide, « Annuler » ou la touche Échap laissent
 * la valeur telle quelle. `onClear` ajoute un bouton « Effacer » (valeur facultative).
 */
export function WheelField<T>({ label, value, onChange, text, wheel, onClear, disabled }: { label: string; value: T; onChange: (v: T) => void; text: string; wheel: (draft: T, set: (v: T) => void) => ReactNode; onClear?: () => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<T>(value);
  return (
    <>
      <button type="button" className="input picker" disabled={disabled} aria-haspopup="dialog" aria-label={label + ' : ' + text} onClick={() => { setDraft(value); setOpen(true); }}>
        <span className={text === '—' ? 'c-moderate' : ''}>{text}</span><Icon name="down" size={16} />
      </button>
      {open && <Popup title={label} onClose={() => setOpen(false)} onOk={() => { onChange(draft); setOpen(false); }} onClear={onClear ? () => { onClear(); setOpen(false); } : undefined}>{wheel(draft, setDraft)}</Popup>}
    </>
  );
}

// ------------------------------------------------------------------ explication repliable (icône « i »)
// `InfoCard` est une carte (section) qui porte l'état ; `InfoToggle` met l'icône « i » à côté du titre ; chaque `Info` est un texte
// masqué par défaut qui s'affiche là où il est écrit quand on appuie sur l'icône. Hors d'une `InfoCard`, `Info` porte sa propre icône.
const InfoCtx = createContext<{ open: boolean; toggle: () => void } | null>(null);

export function InfoCard({ children, ...rest }: { children?: ReactNode; [k: string]: any }) {
  const [open, setOpen] = useState(false);
  const v = useMemo(() => ({ open, toggle: () => setOpen((o) => !o) }), [open]);
  return <InfoCtx.Provider value={v}><section {...rest}>{children}</section></InfoCtx.Provider>;
}

function InfoButton({ open, onClick, inline }: { open: boolean; onClick: () => void; inline?: boolean }) {
  return <button type="button" className={'info-btn' + (inline ? ' inline' : '')} aria-expanded={open} aria-label={$t("Explication")} title={$t("Explication")} onClick={onClick}><Icon name="info" size={18} /></button>;
}

/** Icône « i » à placer dans le titre d'une `InfoCard`. */
export function InfoToggle() {
  const c = useContext(InfoCtx);
  return c ? <InfoButton open={c.open} onClick={c.toggle} inline /> : null;
}

/** Texte d'explication (méthode, lecture d'un graphique…) masqué par défaut. */
export function Info({ children, title }: { children: ReactNode; title?: string }) {
  const c = useContext(InfoCtx);
  const [own, setOwn] = useState(false);
  if (c) return c.open ? <div className="info-text" role="note">{children}</div> : null;
  return (
    <div className="info">
      {title ? <div className="row" style={{ gap: 'var(--space-4)' }}><InfoButton open={own} onClick={() => setOwn(!own)} /><span className="t-caption-strong">{title}</span></div> : <InfoButton open={own} onClick={() => setOwn(!own)} />}
      {own && <div className="info-text" role="note">{children}</div>}
    </div>
  );
}

/** Zone repliable avec flèche : le détail ne s'affiche que si on le déplie. */
export function Disclosure({ title, children, defaultOpen = false }: { title: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="disclosure" data-open={open}>
      <button type="button" className="disclosure-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="grow t-strong">{title}</span>
        <Icon name="down" size={20} style={{ color: 'var(--text-moderate)', transform: open ? 'rotate(180deg)' : undefined }} />
      </button>
      {open && <div className="disclosure-body">{children}</div>}
    </div>
  );
}
