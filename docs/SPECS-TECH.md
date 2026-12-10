# SPECS-TECH — Apogée

**Version** 2.0 (réécriture complète)
**Date** 17 octobre 2026
**Dernier commit décrit** `8538c5f` (dépôt `mathieuoury34-gif/apogee`)

Ce document décrit **comment l'application est construite, telle qu'elle est dans le code**. Toutes les constantes
citées ont été relues dans le code le 16/10/2026. Pour le *quoi* et le *pourquoi* : `PRD.md`. Pour refaire
l'application de zéro, pas à pas : `GUIDE-REPRISE.md`. L'ancienne architecture (React Native / Expo / SQLite /
Drizzle) est archivée dans `HISTORIQUE-RN.md` et **ne s'applique plus**.

---

## 1. Décisions verrouillées

| Sujet | Décision |
|---|---|
| Langage / UI | TypeScript 6, React 19.2.8, aucune bibliothèque d'état (store maison + `useSyncExternalStore`) |
| Construction | esbuild 0.28.2 (`scripts/build.mjs`), ESM, découpage en modules (`splitting`), cibles `es2020 chrome90 safari15` |
| Application | PWA servie par GitHub Pages ; routeur par hash ; service worker avec cache du « shell » |
| Android | Coque **Capacitor 7** (dossier `android-shell/`, projet `android/` généré en CI, jamais versionné) + module natif Kotlin `ApogeeHealth` |
| Stockage local | IndexedDB base `apogee` (stores `records` et `meta`) ; préférences d'appareil dans `localStorage` (`apogee:*`) |
| Synchronisation | Firebase (offre Spark) : Authentication Google + Firestore ; SDK chargé à l'exécution depuis `www.gstatic.com/firebasejs/10.14.1/` (pas dans le bundle) |
| Calcul | Fonctions pures dans `src/domain/`, sans interface ; **rien de calculé n'est stocké** |
| Tests | `node --import tsx --test tests/*.test.ts` : **36 tests** verts ; `tsc --noEmit -p .` limité à `src/` |
| Coût | 0 € (Pages, Actions, Spark). Aucun secret dans le dépôt |
| Identifiants | Android `com.mathieu.apogee` ; schéma de lien `apogee://auth` ; plugin Capacitor `ApogeeHealth` ; formats `apogee/1` et `apogee-backup/1` ; base `apogee` ; clés `apogee:*` ; caches `apogee-shell-<hash>` et `apogee-runtime` |

**Unités et conventions** (héritées, inchangées) : instants `*At` en ISO 8601 UTC ; jours civils `*Date` / `day` en
`AAAA-MM-JJ` **locaux** (le décalage horaire de la montre `zoneOffsetMinutes` décide du jour d'une séance) ; unités
SI partout (mètres, secondes, m/s, watts, bpm, joules pour les calories) ; conversion seulement à l'affichage ;
vitesses de référence VMA/CSS en m/s.

## 2. Arborescence

```
index.html                  écran de démarrage inline, polices, CSS critique, chargeur d'app.js
public/                     manifest.webmanifest, auth.html, icons/ (6 PNG), fonts/ (7 woff2)
scripts/build.mjs           build esbuild → dist/, modulepreload, service worker
src/main.tsx                point d'entrée (importe legacy-keys en premier, charge le store, lance la synchro)
src/App.tsx                 routes, barre d'onglets / barre latérale, feuilles
src/auth.ts                 script de la page de connexion (auth.html)
src/i18n.ts, i18n-en.ts     $t(texte français) → anglais ; dictionnaire EN
src/theme.ts                thème clair / sombre / système
src/sw.template.js          service worker (version et fichiers injectés au build)
src/styles/                 tokens.css (jetons), app.css
src/domain/                 calculs purs (voir §6–§10)
src/data/                   store, idb, sync, actions, backup, excel/xlsx, legacy-keys, firebase-config
src/native/                 bridge (Capacitor), healthSync, notify
src/screens/                Home, Calendar, Editor, Periodization, Sessions, Progress, Analysis, Templates, Coach, Settings, Health, Help, Welcome
src/ui/                     kit (composants), charts (SVG), icons, sport-icons (50 pictogrammes), menu, format, router
tests/domain.test.ts        29 tests ; tests/fixtures/ (migrations SQL de l'ancienne base + make_legacy_db.py)
tools/                      demo.ts (jeu fictif), icons.py (icônes), shots.py (captures) — jamais publiés
android-shell/              configure.mjs, patch-android.mjs, plugin/ApogeeHealthPlugin.kt, res/, keystore/, www/
.github/workflows/publier.yml   (copie de github-workflows/publier.yml)
firestore.rules
docs/                       ANALYSE, coach-context-apogee-1, brief-design-nom-logo, migration-firebase-apogee, + ce dossier
```

Taille du code : ≈ 4 250 lignes dans `src/domain`, `src/data`, `src/native` (hors écrans et interface).

## 3. Modèle de données (`src/domain/types.ts`)

Une seule source de vérité : `AppData`, gardée en mémoire, persistée par enregistrement dans IndexedDB, synchronisée
par enregistrement avec Firestore. Tout enregistrement : `{ id: string, updatedAt: ISO, deleted?: true, … }`.
**Suppression = pierre tombale** (`{id, updatedAt, deleted:true}`) pour que la suppression se propage.

### 3.1 Les 20 collections

| Collection | Contenu (champs principaux) | Clé |
|---|---|---|
| `athlete` | `displayName, birthDate, sex ('M'/'F'), heightCm (facultatif, estimation de la dépense de repos), availability (Weekday[]), equipment (string[]), injuries (InjuryEntry[])` | `main` |
| `race` | `name, raceDate, swim/bike/runDistanceM, targetTotalSeconds, targetSwim/Bike/Run/TransitionSeconds, targetRevisedAt, notes` | `main` |
| `zones` | relevé historisé : `kind ('vma'|'ftp'|'css'|'hr_max'), value (SI), measuredAt, source ('test'|'estimation'|'manual'), notes` | id numérique |
| `phases` | bloc de périodisation : `label, phase, startDate, endDate, intent, objective, notes, idempotencyKey, coachExchangeId` | id numérique |
| `planned` | séance prévue : `discipline (RUN/BIKE/SWIM/STRENGTH/BRICK), plannedDate, title, notes, origin ('manual'|'coach'), idempotencyKey, coachExchangeId, blocks (Block[]), createdAt, editedAt` | id numérique |
| `actual` | séance réalisée : `sourceId, source ('health'|'manual'), discipline (+OTHER), subSport, title, rawExerciseType, startAt, endAt, zoneOffsetMinutes, durationSec, distanceM, calories (J), elevationGainM, avg/max/minHrBpm, hrCoverageRatio, hrSampleCount, avg/maxSpeedMs, hasSeries, edited (EditableField[]), rpe, comment, manualPlannedId, ingestedAt` | id numérique |
| `series` | courbes brutes d'une séance (même id que `actual`) : `hr: [epoch s, bpm][]`, `speed: [epoch s, m/s][]` (≈ 5 Ko par séance) | = id séance |
| `bricks` | paire d'enchaînement spontané : `firstId, secondId, day, status ('confirmed'|'declined')` | id |
| `interruptions` | `label, startDate, endDate, reason (injury|travel|external_load|other), dailyLoadOverride, suspendsReminders, notes` | id |
| `sleep` | nuit : `nightDate (jour du réveil), startAt, endAt, zoneOffsetMinutes, durationSec, sourceId` | = nightDate |
| `resting` | FC de repos du jour : `day, bpm` | = day |
| `weight` | pesée du jour : `day, kg, source ('health'|'manual')` ; une saisie manuelle n'est jamais écrasée, une pesée supprimée n'est pas ré-importée | = day |
| `templates` | semaine type (les anciennes séances favorites, `kind 'session'`, ne sont plus proposées ni créées) : `name, kind ('session'|'week'), items ({offset, discipline, title, notes, blocks}[]), createdAt` | id |
| `energy` | dépense, pas et étages du jour lus dans Health Connect : `day, activeKcal, totalKcal (repos compris), steps?, floors?, source 'health'` (agrégat Health Connect, doublons entre applications écartés par Android) | = day |
| `meals` | journal de repas : `day, kcal, label` (aucune base d'aliments) | id |
| `vitals` | VO₂max et HRV du jour **si la montre les dépose** dans Health Connect : `day, vo2max, hrvMs` (HRV = moyenne des RMSSD du jour) | = day |
| `checkins` | point hebdomadaire : `week (lundi), vo2max, lthrBpm, lthPaceSecKm, hrvMs, hrvStatus, sleepFelt, recoveryFelt (1 à 5), pred5k/10k/Half/MarathonSec, note` | = week |
| `foods` | produit de l'athlète (défaut modifié ou masqué via `base`, ou ajouté) : `category, name, unit, massG, liquid, kcal100, carbs100, protein100, salt100, caffeineMg, mixed, step` (plus petite part) | id |
| `nutri` | réglages d'alimentation (id `main` : `diet, favorites, caffeine, recovery, detail`) et choix propres à une séance prévue (id = id de la séance : `hot, intensity, bells, edits`) | `main` ou id séance |
| `exchanges` | journal coach : `direction ('export'|'import'), schemaVersion, occurredAt, status (applied|rejected|cancelled), operationCount, payloadHash, planValidUntil, exportSessions, importSummary, error` | id |

Règles de champs :
- `actual.sourceId` : `clientRecordId` Garmin (Health Connect) ou `manual:<empreinte FNV-1a>` ou `dossier:…` (reprise coach)
  ou `legacy:…`. **Immuable** ; sert de clé de déduplication.
- `actual.edited` : champs corrigés à la main (`date, discipline, durationSec, distanceM, avgHrBpm`) → assise « saisie ».
- `actual.manualPlannedId` : `undefined` = automatique ; `null` = « n'était pas prévue » ; sinon id du prévu choisi.
- Identifiants créés dans l'app : **numériques** (`Date.now()*1000 + aléa`, strictement croissants) → clés coach
  `session:<chiffres>` / `phase:<chiffres>` (compatibles avec l'ancienne version).
- Empreinte `fnv1a` 32 bits (hex 8 car.) pour les saisies manuelles et les plans coach.

### 3.2 Vocabulaire des blocs (FIGÉ — le format d'échange en dépend)

| Axe | Membres |
|---|---|
| `kind` | `WARMUP, WORK, RECOVERY, REST, COOLDOWN, TRANSITION, SET` |
| `measure` | `TIME, DISTANCE, REPS, OPEN` |
| `setMode` | `REPEAT, AMRAP, EVERY` |
| `targetType` | `NONE, ZONE, PACE, SPEED, POWER, HR, LOAD, RPE` |
| `relativeTo` | `FTP, VMA, CSS, HRMAX, ONE_RM` |

Bloc : `{kind, measure, measureValue, setMode, setCount, setWindowS, targetType, targetLow, targetHigh, relativeTo,
label, notes, discipline, children}`. Règles : profondeur 1 maximum (un SET ne contient pas de SET) ; une récupération
est un bloc **frère** (pas de `restSec`) ; `RECOVERY` actif ≠ `REST` arrêt (sans cible, `TIME` ou `OPEN`) ; pas de
`DRILL` (un éducatif = `WORK` + `targetType NONE` + `notes`) ; `discipline` d'un bloc `null` sauf dans un BRICK ;
`TRANSITION` seulement dans un BRICK ; une séance sans bloc est refusée ; `ONE_RM` jamais résolu en kilos ; allure
en s/km (s/100 m en SWIM), vitesse en m/s, `relativeTo` ⇒ pourcentages.

## 4. Stockage, synchronisation (`src/data/`)

### 4.1 Store (`store.ts`)
- `commit(fn, origin)` : lot atomique de `tx.put(coll, rec)` / `tx.remove(coll, id)`. `origin 'local'` horodate
  (`updatedAt = maintenant`), écrit dans IndexedDB et ajoute `collection/id` à l'ensemble **`dirty`** (file d'envoi,
  persistée sous la méta `dirty` après 300 ms). `origin 'remote'` garde l'horodatage reçu et ne marque rien.
- `replaceAll` (restauration) supprime ce qui manque et réécrit tout ; `mergeAll` fusionne ; `wipeLocal` efface
  l'appareil seulement ; `deleteEverything()` (actions) supprime aussi côté cloud via tombstones.
- Hooks : `useData()`, `useCalc()` (→ `{data, d: Derived}`), `usePrefs()`, `useReady()`.
- **Préférences d'appareil** (`apogee:prefs`, JSON) : `skipLogin, syncedUid, provisionalLoad (défaut true),
  healthSyncedUntil, healthLastRun, healthLastError, healthLastReport, reminderHour (défaut 7)`. Autres clés
  `localStorage` : `apogee:theme`, `apogee:lang`, `apogee:withOther` (bouton « Inclure Autre »).
- `getDerived` met `derive()` en cache par (objet `data`, jour, `provisionalLoad`).

### 4.2 IndexedDB (`idb.ts`)
Base `apogee` version 1, stores `records` (clé `collection/id`) et `meta`. À la **première création**, recopie sans rien
supprimer les bases `quadra` puis `ironapp` si elles existent (migration sans perte des renommages).
`legacy-keys.ts` recopie de même `quadra:*` / `ironapp:*` → `apogee:*` pour `theme, lang, withOther, prefs`
(importé tout en premier dans `main.tsx`). `index.html` lit aussi les trois anciens noms pour le thème.

### 4.3 Firestore (`sync.ts`)
- Chemin : `users/{uid}/iron_{collection}/{id}` (préfixe `iron_` conservé volontairement) =
  `{ data: JSON.stringify(rec), updatedAt, deleted }`.
- **Règle de fusion : le `updatedAt` le plus récent gagne.** Un document distant plus récent que le local n'écrase pas
  un enregistrement local `dirty` plus récent ou égal.
- Envoi : `push()` par lots de 400 (`writeBatch`), planifié 1,2 s après un changement local, relancé à 5 s en cas
  d'échec ; `syncNow()` marque tout comme sale et renvoie tout.
- Écoute : `onSnapshot` sur chacune des 20 collections ; au premier instantané de chaque collection, ce qui n'existe
  que localement part vers le cloud ; quand les 12 sont reçues → `syncedUid` enregistré, état `ok`.
- Persistance hors ligne Firestore : `persistentLocalCache()` (repli `getFirestore`).
- Connexion web : `signInWithPopup` (Google, `prompt: select_account`), repli `signInWithRedirect` si popup bloquée.
  **Dans l'APK** Google refuse les vues web intégrées : `signIn()` ouvre `auth.html?app=1&lang=` dans le navigateur
  du téléphone (plugin Browser) ; la page se connecte et rend le jeton par le lien **`apogee://auth#id_token=…&access_token=…`** ;
  l'app (écoute `appUrlOpen` + `getLaunchUrl`) fait `signInWithCredential`.
- `deleteCloud()` supprime tous les documents du compte (par lots de 400).
- L'app **n'attend plus** la connexion Firebase pour s'afficher (`App.tsx` ne dépend plus de `sync.ready` ; la carte de
  bienvenue patiente).
- **Règles** (`firestore.rules`) : `match /users/{uid}/{document=**} { allow read, write: if request.auth != null && request.auth.uid == uid; }`.
- Configuration (`firebase-config.ts`) : projet **`apogee-d171c`**. Ces valeurs ne sont pas secrètes (la protection
  vient des règles). Tant que `apiKey` est vide, l'app est 100 % locale.

### 4.4 Doublons Garmin (`dedupe.ts`, `actions.mergeDuplicateActuals`)
Deux séances de même `sourceId` = une seule. On garde celle qui a le plus de saisie
(`score = rpe 4 + comment 2 + title 2 + manualPlannedId 4 + edited 4 + hasSeries 1`), départage déterministe
(`ingestedAt` puis `id`), on recopie ce qui manque (rpe, commentaire, titre, rattachement), on supprime l'autre
(séance et série) et on remappe les `bricks`. Lancé au démarrage et 1,5 s après chaque réception du cloud.

### 4.5 Sauvegarde (`backup.ts`)
`{ format: 'apogee-backup/1', exportedAt, data: AppData }`. Anciens formats acceptés : `quadra-backup/1`,
`ironapp-backup/1`. Un test vérifie export → restauration = données identiques, collection par collection.
« Restaurer ou compléter » accepte aussi un dossier coach exporté (détection `isDossier`).

### 4.6 Reprise de l'ancienne base (`sqlite.ts`, `legacy.ts`)
Lecteur SQLite écrit à la main (pages B-tree, ~140 lignes) qui lit le fichier `.db` de l'ancienne app et reconstruit
`AppData` en **conservant les identifiants** (clés coach valides). Le rapport donne le nombre de séances et la date de
la dernière. Limite : le partage Android n'emporte pas le fichier annexe WAL ; une saisie très récente peut manquer
(compléter par le dossier coach ou la lecture Health Connect). Bouton uniquement dans la **carte de bienvenue**.

### 4.7 Dossier coach de l'ancienne app (`dossier.ts`)
Ajoute sans doublon les séances jointes (`sourceId 'dossier:…'`) et prévues absentes ; complète RPE et commentaire ;
quand la montre remonte plus tard une séance de même discipline à ±180 s (`SAME_START_SEC`), elle complète l'entrée au
lieu de la dupliquer.

### 4.8 Exports Excel (`excel.ts`, `xlsx.ts`)
Classeur 11 onglets écrit sans bibliothèque (`jszip` seul) : Tableau de bord, Séances (colonne Enchaînement), Plan (jambes d'un BRICK), Charge, Zones,
Périodisation, Course (objectifs par discipline, total par formule), Alimentation (séances à venir), Aliments (banque), Capacités (mesures de la montre), Suivi (poids, interruptions) ; formules et graphiques recalculés à l'ouverture. Reste en français (les formules filtrent sur les
libellés). Dans l'APK : fichier écrit dans le cache (`Filesystem`) puis feuille de partage (`Share`) ; sur le web :
téléchargement.

## 5. Calculs (`src/domain/`) — valeurs exactes

### 5.1 Série cardio et TRIMP (`hr.ts`)
- Échantillon valide : 25–230 bpm. Durée d'un échantillon = écart au suivant plafonné à **33 s** (`MAX_GAP_SEC`),
  11 s nominaux pour le dernier. Un trou n'est facturé à personne.
- **TRIMP de Banister exponentiel**, échantillon par échantillon : `Σ (dt/60) · r · a · e^(b·r)` avec
  `r = clamp((bpm − repos)/(FCmax − repos), 0, 1)`. Coefficients **Homme a=0,64 b=1,92 ; Femme a=0,86 b=1,64**.
  Minimum 10 échantillons et réserve de FC ≥ 20 bpm, sinon pas de TRIMP.
- **TRIMP sur FC moyenne** (`trimp_avg`) : même formule avec la FC moyenne × durée totale.
- **sRPE** (Foster) : `RPE × minutes`.
- **Dérive cardiaque** : (FC moyenne pondérée 2ᵉ moitié − 1ʳᵉ) / 1ʳᵉ ; chaque moitié ≥ 300 s et ≥ 10 échantillons.
- **Pic soutenu** : plus haute médiane glissante sur 60 s (fenêtre ≥ 75 % remplie), ≥ 30 échantillons.
- Agrégats d'ingestion : trous > 60 s exclus de la couverture.

### 5.2 FC max, FC de repos (`load.ts`)
- `resolveHrMax` : (1) valeur **déclarée** (dernier relevé `hr_max`) l'emporte ; elle n'est relevée que si le **pic
  soutenu observé** (course et vélo seulement, jamais > **210**) la dépasse d'au moins **2 bpm** ; (2) sinon
  max(Tanaka `208 − 0,7·âge`, pic observé) plafonné à 210. `origin` : `test/estimation/manual/observed/tanaka`.
- **FC de repos** : médiane glissante des **14** derniers jours ; repli médiane globale.

### 5.3 Charge par séance (`computeSessionLoads`) — ordre de priorité
1. `trimp` (série cardio + FC max + repos du jour) — assise **mesurée**.
2. `trimp_avg` (FC moyenne saisie) — **estimée**.
3. `srpe` : `RPE × minutes × facteur` — **estimée**. Facteur = **médiane** de `TRIMP ÷ (RPE×min)` sur les séances
   ayant série ET RPE, à partir de **5** paires, borné **[0,12 ; 0,60]** ; **0,30** par défaut.
4. `provisional` (si réglage actif) : médiane de charge/min des séances de **même discipline** sur **90 jours** (hors
   provisoires), sinon toutes disciplines (**jamais** pour OTHER) × durée. Jamais un jour couvert par une
   interruption à forfait.
5. `pending` (charge `null`).
Assise : `measured | estimated | entered | none`. La dérive est calculée avec la série.

### 5.4 Banister, séries quotidiennes (`buildLoadSeries`)
- Charge du jour = somme des séances ; un jour à charge nulle couvert par une interruption à `dailyLoadOverride`
  prend le forfait (jamais ajouté à une charge réelle).
- `fitness(t) = fitness(t−1)·e^(−1/42) + charge·(1 − e^(−1/42))` ; `fatigue` idem avec **7** ; `fraîcheur = fitness −
  fatigue`. **Amorçage** : fitness = fatigue = moyenne des **14** premiers jours. « Amorçage en cours » tant que
  l'historique < **42** jours.
- `coachConstat` : valeurs du jour, variations sur 7 jours, **ACWR = charge cumulée des 7 jours ÷ (charge des 28 jours / 4)**,
  calculé **seulement si 28 jours** de données et chronique > 0 ; jour le plus chargé et sa part ; rampe hebdomadaire.

### 5.5 Forme du jour (`form.ts`)
Quatre composantes (poids) : **sommeil 0,30** (durée de la nuit), **FC de repos 0,25** (direction inverse),
**fraîcheur 0,30** (celle de la **fin de la veille**), **RPE de la veille 0,15** (max du jour précédent, inverse).
(Une cinquième composante, la variabilité cardiaque, a existé quelques heures le 17/10 puis a été retirée : Garmin ne
l'envoie pas à Health Connect.)
Pour chaque composante : référence = médiane des **14 jours précédents** (jour évalué exclu) ; centre 0 pour la
fraîcheur ; écart-type avec plancher (sommeil 1 800 s, FC repos 1,5 bpm, fraîcheur 5, RPE 0,8) ; `z` borné ±2 ;
`score = clamp(50 + 25·z, 0, 100)`. Il faut ≥ **3** observations par composante et un poids cumulé ≥ **0,5** ; les
poids sont renormalisés sur les composantes présentes. Paliers : `<25 Épuisé`, `25–45 Entamé`, `45–65 Correct`,
`65–83 Disponible`, `≥83 Frais`. Historique recalculé sur 120 jours.

### 5.6 Rattachement prévu ↔ réalisé (`links.ts`) — recalculé, jamais stocké
- Un « créneau » par séance prévue (par discipline pour un BRICK) ; durée attendue = estimation des blocs.
- Passe 1 (même jour) : score = **0,6** (`BASE`) + **0,4** (`DURATION_WEIGHT`) × accord de durée
  `1 − |attendu − réel| / max(attendu, réel)` ; sans durée attendue : 0,6.
- Passe 2 (J±1, séance déplacée) : base **0,42** (`SHIFTED_BASE`).
- Glouton par score décroissant ; **garde-fou d'ambiguïté 0,08** : si un concurrent est à moins de 0,08, la paire est
  gelée (pas de rattachement automatique).
- Manuel : `manualPlannedId` (fenêtre de choix **±3 jours**) ; si le prévu a disparu → retour à l'automatique.
- Le coach reçoit `matchConfidence: "linked"` (auto ou manuel) ou `"heuristic"` (repli même jour/même discipline).
- BRICK spontané : deux séances RUN/BIKE/SWIM de disciplines différentes le même jour, non déjà appariées, hors cas
  où les deux sont rattachées au même BRICK prévu.

### 5.7 Estimation durée/distance d'un prévu (`blocks.ts`)
- Une **fourchette** d'allure/vitesse compte pour son **milieu**.
- Une cible **relative** (% VMA, % CSS) se résout avec la dernière valeur connue (% de la **vitesse**) ; le total est
  alors « estimé ».
- Bloc sans cible : allure d'endurance par défaut **70 % de la VMA** (course), **90 % de la vitesse CSS** (natation),
  marquée « approchée ».
- Certitude : `exact | partial | unknown`. Durée et distance se déduisent l'une de l'autre via une allure absolue.

### 5.8 Bilan et alertes (`review.ts`)
- Comparaison au plan : ratio réel/attendu sur l'axe durée (ou distance) ; **conforme si |ratio − 1| ≤ 10 %** ;
  alerte `PLAN_GAP` au-delà de **25 %**. Pour un BRICK, seule la partie de la discipline réalisée est comparée.
- Rapport aux habitudes : charge ÷ médiane des **8 dernières semaines (56 j)**, même discipline, hors provisoires ;
  `> 1,15` plus chargée, `< 0,85` plus légère. Le verdict suit le **plan d'abord**, sinon les habitudes.
- Dérive : interprétable seulement si séance ≥ **20 min**, plan rattaché, effort continu (pas de SET) ; alerte
  `HR_DRIFT_HIGH` si **> 8 %**.
- Alertes d'accueil : `RPE_HIGH_STREAK`
  (3 dernières séances avec RPE ≥ **8**), `LOAD_RAMP` (ACWR **> 1,5**), `PENDING_RPE` (séances des 14 derniers jours en
  attente/provisoires).

### 5.9 Statistiques, objectif
- `stats.ts` : barres sur **12** semaines ; le meilleur record d'allure ne compte que les séances d'au moins **20 min** ; référence par discipline
  (RUN→VMA, BIKE→FTP, SWIM→CSS, allure /100 m en natation) ; `OTHER` exclu du total sauf bouton.
- `objective.ts` : allure/vitesse requise par discipline à partir du temps alloué manuellement (course s/km, natation
  s/100 m, vélo km/h) ; `ofReference = vitesse requise ÷ VMA (ou CSS)` ; **aucun verdict**.

### 5.10 Montre (`health.ts`)
- `exerciseType` Health Connect → discipline : 8, 9 → BIKE ; 56, 57 → RUN ; 73, 74 → SWIM ; 70, 81, 13, 36, 10 →
  STRENGTH ; autres → OTHER (+ sous-sport par `subsports.ts`).
- Séance nouvelle → insérée ; connue → **mise à jour** si la montre apporte ≥ **5** mesures cardio de plus et si elle
  n'est pas corrigée à la main ; séance reprise du dossier coach → complétée. Plusieurs sommeils pour la même nuit :
  le plus long. Lecture : depuis `healthSyncedUntil − 48 h` ; première lecture **400 jours** (avec autorisation
  « historique », sinon 30).
- Poids : dernière pesée du jour (25–300 kg), arrondie au dixième ; une saisie manuelle ou une pesée supprimée n'est
  jamais écrasée / ré-importée. Garmin Connect n'envoie pas le poids (constaté sur l'écran « Data and access » de
  Health Connect) : il vient surtout de la saisie manuelle.

### 5.11 Analyses (17/10/2026) — toutes recalculées, rien de stocké
- `hr.ts › analyzeHr(raw)` : cache `WeakMap` par tableau brut (`clean, peak, drift`) ; les enregistrements sont immuables.
  `sustainedPeak` optimisé (recalcul complet ≈ 16 ms à chaud).
- `zones.ts` : zones en % de la FC max retenue, bornes **60 / 70 / 80 / 90 %** (Z1 … Z5) ; classes facile (< 80 %), soutenue
  (80–90 %), intense (≥ 90 %) ; RUN, BIKE, SWIM (OTHER en option), STRENGTH exclu ; le dernier échantillon compte le
  pas nominal (11 s).
- `compliance.ts` : respect du plan (l'écran montre les 3 dernières semaines et les 3 derniers mois, vides compris ; couleurs : vert ≥ 80 %, orange 50–79 %, rouge < 50 %) ; séances prévues échues rattachées ; jours d'interruption
  exclus ; temps seulement pour les séances de durée connue.
- `loadByDiscipline.ts` : forme de fond linéaire par discipline (SWIM, BIKE, RUN, STRENGTH, OTHER, FORFAIT) ; la somme
  redonne la forme totale (testé).
- `forecast.ts` : charge d'une séance prévue = durée estimée des blocs × charge par minute médiane des 90 jours de la
  discipline ; projection de Banister (42 / 7 j) ; ACWR sur 28 jours glissants ; horizon ≤ 200 jours ou « jusqu'à la fin du
  plan » ; l'intensité n'est pas modélisée.
- `records.ts` : meilleur segment en **temps de déplacement** (intégration trapézoïdale de la vitesse ; un trou > 30 s =
  pause, exclue du temps comme du chemin ; franchissement interpolé ; passes avant et arrière ; courbe recalée sur la
  distance enregistrée de la séance si le rapport est entre 0,85 et 1,15, sinon courbe inutilisable → repli « séance
  entière » à 3 % près ; vitesse plausible maximale par distance) ; efficacité = vitesse × 60 ÷ FC moyenne sur séances ≥ 20 min,
  course : FC 65–85 % de la FC max, dénivelé < 2 % ; vélo : FC 55–85 %, dénivelé < 3 % ; 4 dernières semaines contre 4
  précédentes, ou dernière séance contre précédente dès 2 séances comparables (compteurs de diagnostic sinon) ; enchaînements
  (paire confirmée ou BRICK prévu, transition ≤ 45 min, allure contre médiane 90 jours) ; `suggestZones` : VMA = meilleur
  6 min des 90 jours (si ≥ 1 % au-dessus de la valeur actuelle), CSS = 200 ÷ (t400 − t200).
- `body.ts` : poids (moyenne 7 j, écart avec les 7 jours précédant le 28ᵉ jour) ; sommeil (moyenne 7 nuits contre 21,
  coucher médian et écart-type sur 14 nuits, 5 minimum). Durée = **temps réellement endormi** quand Health Connect fournit les
  étapes (SLEEPING 2, LIGHT 4, DEEP 5, REM 6 ; plugin `asleepSec`, champ `fromStages`), sinon temps passé au lit
  (début–fin) ; une nuit avec étapes remplace une nuit sans. Relecture unique de 400 jours (préférence `healthSleepAsleep`,
  posée seulement quand l'APK renvoie `asleepSec`) — **nécessite l'APK à jour**.
- `summary.ts` : bilan de semaine ; `review.ts` : alerte `INJURY_LOAD` (blessure déclarée non résolue + ACWR ≥ **1,3** ou
  semaine ≥ **25 %** au-dessus de la précédente).

### 5.11 bis Charge « à la Garmin », calories, point hebdomadaire (27/10/2026)
- `loadStatus.ts` (estimations Apogée, jamais présentées comme celles de Garmin) : `acuteSeries` = charge des 7 jours ; chronique =
  charge des 28 jours ÷ 4 (disponible dès 28 jours) ; **entonnoir** = chronique × **0,8** (bas), × **1,3** (haut de la zone optimale), × **1,5**
  (seuil « élevé ») ; rapport = aiguë ÷ chronique. `statusOf(rapport, variation de la forme sur 7 j)` : > 1,5 *Surcharge* ; > 1,3 *Charge élevée* ;
  0,8–1,3 : forme ≥ +1 *Productif*, ≤ −1 *Peu productif*, sinon *Maintien* ; < 0,8 *Récupération*, ou *Désentraînement* si < 0,5 et forme ≤ −1.
  `weeklyStatus` évalue chaque semaine (lundi → dimanche) à son dernier jour (ou aujourd'hui). `loadFocus` : charge des 28 derniers
  jours répartie en faible aérobie (Z1–Z3) / aérobie élevée (Z4) / anaérobie (Z5) selon le temps par zone de la courbe cardiaque
  (à défaut, FC moyenne de la séance) ; repères indicatifs `FOCUS_REF`. UI : `ui/loadkit.tsx` (AcuteLoadChart, RatioChart, StatusStrip, FocusBars).
- `energy.ts` : `bmrKcal` (Mifflin-St Jeor : 10 × kg + 6,25 × cm − 5 × âge ± 5/161, exige sexe, taille, naissance, poids) ; `dayEnergy` :
  actives = Health Connect, sinon somme des séances ; repos = total − actives (Health Connect) sinon BMR estimé (étiqueté) ; apport = journal ;
  bilan = apport − dépense (seulement avec un repas saisi). `weekEnergy` : 7 jours.
- `healthExtra.ts` : `ingestEnergy` / `ingestVitals` (n'écrivent que ce qui a changé). Plugin Kotlin : `readDailyEnergy` (agrégat par jour local,
  `aggregateGroupByPeriod`), `readVo2Max`, `readHrv` ; permissions `READ_VO2_MAX`, `READ_HEART_RATE_VARIABILITY` (à ré-autoriser après
  réinstallation de l'APK). La carte Montre affiche combien de valeurs de chaque sorte ont été lues. **Sonde** : Garmin n'envoie peut-être
  ni VO₂max ni HRV ; le formulaire hebdomadaire reste alors la seule source.
- `checkin.ts` : une fiche par semaine (id = lundi), pré-remplie par `vitals` ; rappel local le dimanche à 18 h si la fiche manque (`notify.ts`).
- Menus (27/10) : Séances = Journal | Statistiques (+ bilan de semaine, zones de FC, records, efficacité, enchaînements) ; Progression = Charge | Santé |
  Capacités | Objectif (routes `/progression`, `/sante`, `/capacites[/vma|ftp|css|fcmax]`, `/objectif` ; `/progression/zones` reste un alias) ;
  Calendrier › Interruptions (`/calendrier/interruptions`) ; Paramètres › Athlète = Profil seul. L'écran Analyse n'existe plus : ses cartes
  (`screens/Analysis.tsx`) sont réparties.

### 5.11 ter Fenêtres à méthodes publiées (27/10/2026, `science.ts` + `capacity.ts` + `screens/Capacity.tsx`)
Tout est recalculé (rien n'est stocké), étiqueté « estimation Apogée » ; les **entrées** viennent de formules publiées, les **échelles de lecture** (0–100, niveaux, poids) sont propres à Apogée.
- **Training Effect** (par séance, `trainingEffects`) : aérobie = 5 × (1 − e^(−1,1 × charge ÷ référence)), charge = TRIMP de Banister (proxy de l'EPOC, Firstbeat 2014),
  référence = 75ᵉ centile des charges des séances de 10 min et plus des 90 jours précédents (70 par défaut sous 5 séances) ; une séance à la référence ≈ 3,3. Niveaux :
  < 1 aucun, 1–2 léger, 2–3 maintien, 3–4 amélioration, 4–4,8 forte amélioration, ≥ 4,8 surcharge. Anaérobie = 5 × (1 − e^(−t₅ ÷ 12 min)), t₅ = temps ≥ 90 % de la FC max (approximation).
- **VDOT / prédictions** : Daniels et Gilbert (VO₂ = −4,60 + 0,182258 v + 0,000104 v² ; fraction soutenue 0,8 + 0,1894393 e^(−0,012778 t) + 0,2989558 e^(−0,1932605 t)) ; temps prévu par dichotomie ;
  Riegel T₂ = T₁ × (D₂/D₁)^1,06 (rapport de distances 0,5–4,3, meilleur effort récent de 3, 5, 10 ou 21,1 km sur 90 jours, segment glissant de `records.ts`). Colonne « montre » = point hebdomadaire.
- **VO₂max** (`vo2maxEstimate`) : (1) sorties de course ≥ 20 min, pente ≤ 2 %, dérive cardiaque ≤ 8 %, 60 derniers jours : VO₂ = 0,2 v(m/min) + 3,5 (ACSM), VO₂max = 3,5 + (VO₂ − 3,5) ÷ %FC de réserve (Swain et Leutholtz 1997, %FCR entre 60 et 98 %), médiane d'au moins 3 sorties ;
  (2) Uth 2004 : 15,3 × FC max ÷ FC de repos ; (3) VDOT du meilleur effort (borne basse). Valeur retenue = (1) sinon (2). Course à pied uniquement.
- **Disponibilité** (`readiness`) : score 0–100 = moyenne pondérée de sommeil de la nuit (0,25 ; 8 h = 100, 4 h = 0, Hirshkowitz 2015), sommeil des 3 nuits (0,10), FC de repos au-dessus de la médiane 14 j
  (0,20 ; −12,5 points par bpm, Buchheit 2014), rapport aigu/chronique de la veille (0,25 ; 100 sous 1,0, 75 à 1,3, 45 à 1,5, 0 à 2,0, Gabbett 2016), fraîcheur (0,20, composante de la forme du jour).
  Poids des manquants répartis ; il faut ≥ 2 facteurs et 0,45 de poids. Niveaux : ≥ 85 au top, ≥ 70 élevée, ≥ 50 moyenne, ≥ 30 faible, sinon très faible. **HRV non utilisée.**
- **Réserve d'énergie** (`energyReserve`, version simplifiée du Body Battery) : réveil = min(100, soir de la veille + 80 × min(1, sommeil ÷ 8 h) × facteur FC de repos) ; soir = max(5, réveil − 35 − 40 × charge du jour ÷ référence). Paramètres propres à Apogée, tendance seulement.
- **Endurance** : 0,4 × VO₂max (30 → 0, 60 → 100) + 0,3 × volume 28 j (10 h/semaine = 100) + 0,3 × sortie la plus longue (3 h = 100) ; sans VO₂max, moyenne des deux autres (Joyner et Coyle 2008 ; Maunder 2021).
  **Côtes** : 0,5 × D+ hebdomadaire 28 j (1 200 m = 100) + 0,5 × meilleure VAM d'une sortie vallonnée (pente moyenne ≥ 2,5 %, ≥ 20 min, ≥ 100 m ; 600 m/h à pied, 700 m/h à vélo = 100).
- Point hebdomadaire : champs `hrvMs` / `hrvStatus` conservés dans le type (données existantes) mais plus saisis ni tracés ; plus de pré-remplissage HRV.
- Tests : `science du sport…` (tables de Daniels : 5 km 20:00 → VDOT 49,8, marathon 3:00 → 53,5), disponibilité, VO₂max/prédictions sur un historique synthétique, côtes (41 tests).

- Convention UI (27/10) : toute explication de méthode, d'équation ou de lecture de graphique s'écrit `<Info>…</Info>` (`ui/kit.tsx`, icône « i », `aria-expanded`, masquée par défaut). Dans une carte, la section s'écrit `<InfoCard>` et l'icône se place à côté du titre avec `<InfoToggle />` : tous les `<Info>` de la carte apparaissent au même endroit, à l'appui. Hors carte, `<Info>` garde sa propre icône. Les états vides, avertissements (`.note`) et valeurs restent en clair.
- Convention UI (28/10) : toute valeur de temps, de distance ou d'intensité se choisit à la roulette **dans une fenêtre pop-up** (`WheelField` de `ui/kit.tsx`, champs typés dans `ui/wheels.tsx`) : la case affiche la valeur, un appui ouvre la roulette, « OK » valide, « Annuler » ou Échap ne changent rien, « Effacer » vide une valeur facultative. Plus de roulette en ligne ni de saisie au clavier pour ces valeurs. Le `Popup` passe par un portail (`react-dom`) au-dessus des feuilles.
- Sommeil (28/10) : `mergeSleepParts` recolle les sessions séparées de 90 min au plus avant le choix de la nuit du jour de réveil ; relecture unique des nuits (`healthSleepMerged`). Calories (28/10) : `Athlete.restKcal` optionnel ; si présent, repos = restKcal (au prorata de l'heure pour aujourd'hui), actives = total Health Connect − repos.

### 5.12 Fichier .FIT d'entraînement (`fit.ts`, `data/exportFit.ts`)
En-tête 14 octets (protocole 2.0, profil 21.32), messages `file_id` (type 5, fabricant 255), `workout` (sport, nombre
d'étapes, nom 32 octets, sous-sport) et `workout_step` (nom 20 octets, durée temps en ms / distance en cm / répétitions /
ouverte, cible, bornes, intensité), CRC-16 FIT (en-tête et fichier). Cibles : allure ou vitesse → vitesse en mm/s (borne
basse = allure lente) ; puissance → W + 1000 (% FTP résolu si FTP connue) ; FC → bpm + 100 (% FC max résolu). Une valeur
seule devient une fenêtre de ± 3 %. Une cible sans référence, une zone, une charge ou un ressenti → étape ouverte avec
avertissement. `SET` répété → étapes puis étape de répétition (`repeat_until_steps_cmplt`) ; AMRAP → une étape chronométrée.
BRICK → un fichier numéroté par jambe (« 1/3 natation … », transition retirée mais rappelée dans les notes de la dernière étape). Plus de 50 étapes → avertissement. Copie manuelle dans
`GARMIN/NewFiles` (ou `GARMIN/Workouts`) de la montre.

## 6. Échange coach (`coach.ts`, contrat `docs/coach-context-apogee-1.md`)

- `SCHEMA = 'apogee/1'` ; alias acceptés `quadra/1`, `ironapp/1`. Le dossier exporté est **construit à l'export** :
  `athlete, race, zones (valeur SI + unité m_s/w/bpm), phases, loadSummary (fitness, fatigue, freshness, ratio,
  volumes sur 6 semaines, srpeFactor, méthodes), upcomingPlannedSessions (56 jours), recentPlannedSessions
  (statut done/missed), recentActualSessions (sélection), responseContract {instructions, example}`.
- `refKey` = `idempotencyKey` ou `session:<id>` / `phase:<id>`.
- Import : analyse (tolère les balises ```json), validation par opération, aperçu `Preview` (created / updated /
  deleted / rejected / noop + `malformedCount`), empreinte `payloadHash` (FNV-1a) pour signaler un plan déjà importé ;
  chevauchement des phases vérifié **après** import dans l'ordre du fichier ; une opération invalide n'invalide pas le
  fichier ; `planValidUntil` alimente les rappels.
- Les séances modifiées par l'athlète portent `editedAt` ; l'export les marque `editedByAthleteAt`. Le coach qui les
  réécrit remet `editedAt` à `null`.

## 7. Rappels (`native/notify.ts`, APK uniquement)
Reprogrammés **en entier** à chaque changement (annulation des notifications en attente puis `schedule`) :
séance prévue dans les **3** prochains jours non encore réalisée ; plan à échéance (**3** jours avant `planValidUntil`) ;
plan échu (**7** jours après, relance tous les **7** jours) ; aucun rappel un jour couvert par une interruption à
`suspendsReminders`. Heure = `reminderHour` (défaut **7**). Plugin `LocalNotifications` (icône `ic_stat_apogee`,
couleur `#16181B`), `allowWhileIdle: true`.

## 8. Interface

- **Routes** (hash) : `#/accueil`, `#/calendrier[/…]`, `#/seances[/saisie|/<id>|…]`, `#/progression`, `#/coach`,
  `#/parametres[/profil|/aide|…]`. `calendrier/editer`, `seances/saisie`, `parametres/profil` sont plein écran. Au
  lancement (hors rechargement) on arrive toujours sur l'Accueil. Le retour d'Android ferme feuilles puis écrans
  (historique du navigateur, profondeur dans `history.state`). Période du calendrier dans l'adresse (`?sem=`, `?mois=&sel=`).
- **Mise en page** : mobile = barre d'onglets à 5 entrées ; ordinateur = barre latérale avec logotype serif ;
  groupes à deux colonnes qui se remplissent d'eux-mêmes (`.dmasonry`) — la grille ne doit **pas** répartir la hauteur
  restante (`align-content`), cause de l'espace parasite corrigé le 16/10.
- **Composants** (`ui/kit.tsx`) : cartes, feuilles (gestes tactiles isolés : ils ne remontent pas à l'écran dessous),
  sélecteur de date, `SportPicker` (50 pictogrammes `sport-icons.ts`), menu d'appui long (`menu.tsx`, 380 ms),
  graphiques SVG maison (`charts.tsx`), icônes (`icons.tsx`). Sélection de texte désactivée sauf champs, `pre`, `code`,
  `.selectable`.
- **Éditeur** : glisser-déposer entre séries (trait bleu = point de dépôt, vers la droite pour entrer dans une série),
  duplication, couleurs par type de bloc (échauffement/retour au calme vert, effort rouille, récupération bleu, repos
  gris, transition prune, série violet).
- **Graphiques de charge** : trois panneaux à échelles séparées (forme de fond + fatigue / charge du jour / fraîcheur),
  valeurs aberrantes écrêtées, vue par défaut 1 semaine.
- **Annuler** : `Snapshot` (état avant) + bandeau de toast avec `undo`.
- **Thème** : `light | dark | system` (`apogee:theme`), application immédiate dans `index.html` avant le premier dessin.
- **Langue** : `$t("texte français", {vars})` ; `EN[texte français]` ; changer de langue recharge l'app ; ne sont jamais
  traduits : données saisies, contrat `apogee/1`, classeur Excel.
- **Aide** : `screens/help-content.ts` (FR/EN). Les chiffres doivent rester alignés sur ce document.

### 8.1 Jetons de design (`styles/tokens.css`)
Typographie : Montserrat 500/600/700 (titres, boutons), Open Sans 400/600/700 (texte), Cormorant Garamond 600
(logotype). Couleurs : action/encre `#16181B` (hover `#2C3035`), secondaire `#3E7A86`, tertiaire `#1D6E80`, papier
`#FBFAF7`, surfaces `#F2F0EA`, brand-minimal `#E9E3D6` (fond d'icône), texte `#16181B`/neutre `#55595F`, succès
`#2E7560`, critique `#8E2B20`, avertissement `#9A6B12`, info `#1D6E80`. Disciplines : RUN `#B4432A`, BIKE `#9A6B12`,
SWIM `#1D6E80`, STRENGTH `#4B4499`, BRICK `#7C3663`, OTHER `#6B6F76` (fonds clairs `-bg`). Rampe de forme :
depleted `#4A3A6B`, strained `#4C5C8E`, steady `#3E7A86`, ready `#4E9C86`, fresh `#7BBFA8`. Mode sombre : fond `#0E1215`.

## 9. Service worker et démarrage

**`src/sw.template.js`** (version = SHA-256 des fichiers de `dist`, 10 car. ; liste de fichiers injectée par le build) :
- Installation : `caches.addAll` avec `cache: 'reload'` (jamais le cache HTTP de GitHub Pages, ~10 min : sinon un ancien
  `app.js` se retrouvait rangé avec de nouveaux modules → **écran noir**, corrigé le 16/10) ; `skipWaiting`.
- Activation : supprime `iron-*`, `quadra-*` et les anciens `apogee-shell-*` ; `clients.claim`.
- **Navigations servies depuis le cache** (`caches.match('./')` sinon réseau) : démarrage immédiat, même hors ligne ; une
  nouvelle version prend la main au lancement suivant. `auth.html` jamais mis en cache.
- Polices Google/gstatic et SDK Firebase : cache runtime « stale-while-revalidate ». Autres origines (Firestore) : réseau.
- **Dans l'APK (WebView `; wv)`) le service worker est contourné et désinstallé** : Capacitor doit voir chaque page
  pour y injecter son pont. Conséquence : l'APK n'ouvre pas hors ligne (il charge le site à distance).

**Chaîne de démarrage (`index.html`)** — objectif : jamais de noir/blanc intermédiaire, animation fluide partout.
1. Premier octet : fond encre `#16181B` (`:root:not(.app-ready)`) + `#splash` (3 lunes en SVG séparés, 128 px,
   `animation` limitée à `transform`/`opacity`, `will-change`, lueur par `radial-gradient`, délais .1/.35/.6 s,
   `prefers-reduced-motion` respecté).
2. Polices **servies localement** (`public/fonts`, 7 woff2) et préchargées ; `app.css` chargé en non bloquant
   (`media=print` → `all` au `onload`, avec `window.__css`).
3. Script inline : `MIN = 1700` ms d'affichage minimum ; `go()` retire le splash (fondu 0,3 s) quand l'app a rendu
   (`window.apogeeReady`) **et** que la feuille de style est prête **et** que 1,7 s sont écoulées ; sécurité à 8 s ;
   `hideNative()` appelle `ApogeeHealth.hideSplash` (APK) quand la page a dessiné son écran.
4. `app.js` est importé **800 ms après** le début (`setTimeout(import('./app.js'), d)`) pour ne pas occuper le fil
   principal pendant l'animation (cause des saccades sur téléphone). `scripts/build.mjs` injecte les `modulepreload` à la
   place du marqueur `  <!-- modulepreload -->` (le build **échoue** si le marqueur est absent).
5. Côté Android : `Theme.SplashScreen` (fond `#16181B`, logo `ic_launcher_foreground`) maintenu par
   `setKeepOnScreenCondition(!SplashGate.ready && < 4 s)` jusqu'à `hideSplash`.

## 10. Android (`android-shell/`)

- `configure.mjs` : écrit `capacitor.config.json` avec `appId com.mathieu.apogee`, `appName Apogée`, `webDir www`,
  `server.url = SITE_URL` (cleartext false), `allowNavigation [host, www.gstatic.com, *.googleapis.com,
  *.firebaseapp.com]`, `backgroundColor #16181B`, LocalNotifications (icône/couleur).
- `npx cap add android` puis `patch-android.mjs` (**idempotent**) : permissions Health Connect (lecture seule :
  EXERCISE, HEART_RATE, SPEED, DISTANCE, ACTIVE_CALORIES_BURNED, TOTAL_CALORIES_BURNED, ELEVATION_GAINED, SLEEP,
  RESTING_HEART_RATE, WEIGHT, **READ_HEALTH_DATA_HISTORY**) + `POST_NOTIFICATIONS` ; `queries` vers
  `com.google.android.apps.healthdata` ; filtre `ACTION_SHOW_PERMISSIONS_RATIONALE` ; lien `apogee://auth` ;
  `activity-alias ViewPermissionUsageActivity` (Android 14) ; `minSdk 26` ; Kotlin 2.0.21 ; Java 21 ; dépendances
  `androidx.health.connect:connect-client:1.1.0-alpha10`, coroutines 1.8.1, activity-ktx 1.9.3 ; **keystore de debug
  versionné** (`android-shell/keystore/apogee-debug.keystore`, mots de passe `android`, alias `androiddebugkey`) pour que
  toute version s'installe **par-dessus** l'ancienne ; `MainActivity.java` généré (SplashScreen + `registerPlugin`) ;
  icônes `res/` ; thème de lancement ; fond de fenêtre sombre.
- Plugins Capacitor : app, browser, filesystem, local-notifications, share (7.x).
- **Module `ApogeeHealth`** (`plugin/ApogeeHealthPlugin.kt`) : `hideSplash`, `availability`, `permissions`,
  `requestAccess`, `openSettings`, `readSessions(range)`, `readSleep(range)`, `readResting(range)`,
  `readWeight(range)`. Lecture seule.
  `readSessions` rend, par séance : `id, clientRecordId, startTime, endTime, startZoneOffsetSeconds, exerciseType,
  distanceM, activeKcal, totalKcal, elevationM, hr[], speed[]`.
- L'APK affiche le **site publié** : une mise à jour du site met l'app à jour sans réinstaller. Réinstaller l'APK
  seulement si le module natif ou l'écran de lancement change (le « Release apk » est reconstruit à chaque envoi).

## 11. Construction, publication

- `npm run build` : copie `public/` et `index.html` dans `dist/`, esbuild (`app.js` + `auth.js`), `modulepreload`,
  service worker. `npm run dev` : serveur local http://127.0.0.1:5173.
- **CI** (`.github/workflows/publier.yml`, déclenché à chaque envoi sur `main` + manuel, `concurrency publier`) :
  job `web` = `npm install` (pas de lockfile) → `npm test` → `npm run typecheck` → `npm run build` →
  `configure-pages` → `upload-pages-artifact` → `deploy-pages` ; job `apk` (après `web`) = Java 21 Temurin, SDK
  Android déjà présent sur `ubuntu-latest` (ne PAS ajouter `setup-android`), calcule `SITE_URL`
  (`https://<owner>.github.io/<repo>/`), `npm run configure`, `npx cap add android`, `npm run patch`, `npx cap sync
  android`, `./gradlew assembleDebug`, publie `apogee.apk` dans la release de tag **`apk`** (nom « Apogée — APK
  Android », `make_latest`). Versions des actions : checkout/setup-node/setup-java v5, upload-artifact v4,
  configure-pages v5, upload-pages-artifact v3, deploy-pages v4, action-gh-release v2.
- Pas de `@types/node` : `tsc` est limité à `src/` ; les tests tournent avec `tsx`.

## 12. Tests (`tests/domain.test.ts`, 29 tests)
Dates et semaines ; lecteur SQLite + reprise ; TRIMP/dérive ; FC max (valeur saisie jamais écrasée) ; sRPE recalé et
charge provisoire ; Banister (série continue, amorçage, forfait) ; forme du jour (fraîcheur du réveil, référence sans
le jour même) ; estimation durée/distance (fourchette, % VMA) ; rattachement (J±1) ; import manuel en lot ; coach
(export, import, chevauchement après import) ; Health Connect (mise à jour d'une série tardive, nuit la plus longue) ;
bloc sans cible ; BRICK ; dossier coach de l'ancienne app ; sauvegarde (aller-retour exact) ; anciens noms de
formats ; doublons Garmin ; cache cardiaque ; respect du plan ; zones de FC ; records ; forme par discipline (somme) ;
prévisionnel ; alerte blessure ; estimation de VMA ; poids et sommeil ; ingestion du poids (la saisie manuelle n'est pas écrasée) ; fichier
.FIT (lecteur indépendant : CRC, étapes, cibles, répétitions, BRICK). Les fixtures SQL reproduisent les migrations Drizzle de l'ancienne base.

## 13. Pièges rencontrés (à ne pas refaire)

1. **Cache HTTP de GitHub Pages + service worker** : toujours `cache: 'reload'` à l'installation du shell.
2. **Animation de démarrage saccadée sur téléphone** : tout ce qui n'est pas `transform`/`opacity` occupe le fil
   principal ; ne jamais animer de `filter`/SVG interne ; différer `app.js`.
3. **Trou noir/blanc entre l'écran natif et la page** : maintenir l'écran natif jusqu'à `hideSplash`.
4. **Google refuse la connexion dans une WebView** : passer par le navigateur + `apogee://auth`.
5. **Service worker et Capacitor** : le contourner dans la WebView, sinon Capacitor n'injecte pas son pont (carte
   Montre « web »).
6. **Firestore 1 Mo par document** : un document par enregistrement, jamais un document par collection.
7. **`pkill -f` dans les scripts de test** : le motif peut matcher le shell lui-même (code 144).
8. **`tsc` sans `@types/node`** : limiter à `src/`.
9. **Gradle/CI** : le SDK Android est déjà sur le runner ; `setup-android` casse la construction.
10. **Renommages** : jamais de perte — recopier clés `localStorage` et bases IndexedDB, accepter les anciens noms de
    formats, garder la même clé de signature.
11. **Dépôt GitHub renommé** : l'URL du site, `SITE_URL` de la CI et `server.url` de l'APK changent ensemble ;
    renommer le dépôt est une action de Mathieu (le proxy de Claude la bloque).
12. **Éviter les dates en dur dans l'UI** : le jour civil dépend du décalage horaire de la séance (`sessionDay`).
13. **Ne jamais livrer de diff à recopier** : toujours des fichiers complets (leçon de l'ancienne version).
14. **Mettre à jour l'Aide** (`help-content.ts`) quand un chiffre de calcul change.


## Addendum 28/10/2026 — modèle de charge, graphes à période, sommeil, pas et étages

- **Charge de séance (hr.ts)** : `epocRate(x) = 60 · max(0, x − 0,195)^5` par minute, x = FC / FC max (plafonné à 1,05) ; effort rapide `E ← E + (taux·τ − E)(1 − e^(−Δt/τ))`, τ = 20 min, **plus un fond lent non saturant** `L ← L + 0,165 · taux · Δt(min)` (`EPOC_SLOW_SHARE`) ; charge = pic de E + L ; chaque mesure vaut au plus 120 s (`EPOC_HOLD_SEC`) ; le temps manquant au-delà est comblé à l'intensité moyenne ; variante FC moyenne `taux(x_moy) · (τ(1 − e^(−T/τ)) + 0,165·T)` (`epocConstant`), inversée par `avgHrForLoad`. **Natation : charge × `SWIM_LOAD_FACTOR` (1,3)** via `disciplineLoadFactor`, appliqué dans `computeSessionLoads` (séries et FC moyenne) et dans l'inverse `avgHrForLoad(…, factor)` utilisé par l'import. **FC moyenne seule : × `AVG_HR_CORRECTION` (1,25)** (la moyenne lisse les pics ; rapport courbe ÷ moyenne médian 1,20 course, 1,32 vélo, 1,35 natation). Constantes ajustées le 04/11 sur 43 séances Garmin (21 courses, 13 vélos, 3 natations, 3 renforcements, 3 randonnées) : écart moyen 14,9 % sur les 40 séances hors randonnées (validation croisée 8 blocs : 15,9 %), total −0,3 %, randonnées 1,01 / 1,00 / 1,10. Les clés de méthode (`trimp`, `trimp_avg`, `srpe`, `provisional`, `pending`) sont inchangées. Poids de zone de la répartition (`ZONE_LOAD_WEIGHT`) = `epocRate` au centre des zones.
- **Fenêtres de période** : `usePeriod` (durée + décalage, pas d'une fenêtre), `PeriodBar`, `useDaySel` (jour lu, mémorisé par date), `DayChart` (barres / flottantes / courbe / empilées), `Readout` (bandeau = légende + valeurs), `KeyFigures`.
- **Capacités** : `capacityHistory` quotidien (365 j max) ; `sessionEfforts` et `sessionVo2` en cache ; VO₂max = moyenne pondérée (demi-vie 21 j, 60 j, valeurs à ±15 % de la médiane) ; prédictions = meilleurs efforts 90 j × (VO₂ de l'époque / VO₂ actuelle, borné ±10 %) puis Riegel 1,12, puis coefficient médian de calage sur la montre (point hebdomadaire).
- **Réserve d'énergie** : recharge 80, dépense de base 55, séance 25 par charge de référence (recalé sur la semaine Garmin du 22–28/10) ; `energyReserve(data, d, span, endDay)`.
- **Sommeil** : `SleepNight.edited` ; `saveSleepNight` / `resetSleepNight` (actions) ; `ingest` ignore une nuit `edited` ; rappel local chaque matin (`prefs.sleepReminder`, `sleepReminderHour`, 3 jours glissants, ouvre `/progression/sante`).
- **Pas et étages** : permissions `READ_STEPS`, `READ_FLOORS_CLIMBED` (patch-android) ; méthode plugin `readDailyActivity` (agrégats journaliers, lecture séparée de la dépense) ; fusion par jour dans `ingestEnergy` ; relecture unique de 120 jours (`prefs.healthActivityScan`).


## Addendum 28/10/2026 (3e série) — ancres, périodes, énergie

- **Ancres** : `?ancre=nom` dans l'URL ; les cibles portent `data-anchor="nom"` ; `useAnchorScroll` (App.tsx) fait défiler et déclenche `.anchor-flash`. Requêtes complémentaires : `mesure=steps|floors`, `vue=forme`. Les notifications locales (`native/notify.ts`) utilisent les mêmes routes.
- **Périodes** : `SPANS` = 7, 14, 30, 90, 180, 365, 0 (Tout) ; `DEFAULT_SPAN = 7` ; `PeriodBar` sans option. Statut d'entraînement : `dailyStatus` (une case par jour, ≤ 31 j) sinon `weeklyStatus`. `weeklyZones(..., fromDay?)` et `weeklyVolume(..., fromDay?)` acceptent un début de fenêtre.
- **Composants** : `Info({title?})` ; `Disclosure({title, defaultOpen})` (flèche dépliable).
- **Énergie (Health Connect)** : les agrégats sont filtrés sur les origines Garmin (`garminOrigins`) pour ne pas mélanger plusieurs applications ; `BasalMetabolicRateRecord` lu (`basalKcal`) ; priorité du repos : réglage Profil (`restKcal`) > dépense de base > différence totale − active (`restHow` = setting / basal / split / estimation). Relecture unique de 120 jours (`prefs.healthEnergyScan`).
- **Point hebdomadaire** : donnée de montre séparée (`checkins`) ; n'écrase jamais un calcul `derive()`.


## Addendum 29/10/2026 — énergie sans doublon, hors ligne

- **Lecteur Health Connect (ApogeeHealthPlugin.kt)** : `garminOrigins` = sources dont le paquet contient « garmin » (pas et calories totales, 7 jours). Pour chaque type (`steps`, `floors`, `active`, `total`) : mesures lues par tranches de 30 jours, doublons exacts écartés, puis `dayTotals` : mesures triées de la plus courte à la plus longue, un intervalle déjà compté n'est jamais recompté (`Cover`, arbre d'intervalles), partage au prorata entre jours locaux (`spread`). Sans source Garmin trouvée : agrégats Health Connect comme avant. Réponse : `days`, `origins`, `version: 2`. `diagnoseGarmin` : somme brute, total sans doublon, nombre de recouvrements, dernière mesure, applications qui écrivent des pas.
- **Synchronisation** : `healthGarminScan` ('2') ; tant qu'il n'est pas posé (et seulement si l'APK répond `version: 2`), relecture de 180 jours ; ensuite les 7 derniers jours à chaque lecture (les dernières heures d'une journée arrivent en retard).
- **Hors ligne (site)** : `main.tsx` enregistre `./sw.js` tout de suite si `document.readyState === 'complete'` (le programme s'exécute après `load`) ; manifest `background_color`/`theme_color` = `#16181B` ; `refreshThemeColor()` (theme.ts) appelée à la disparition de l'écran de démarrage ; test `python3 scripts/pwa-offline-check.py dist apogee "Apogée"` (serveur réellement arrêté).
- **Hors ligne (APK)** : `MainActivity.openOfflineIfNeeded` : sans réseau au lancement, cache du WebView `LOAD_CACHE_ELSE_NETWORK` et rechargement de l'adresse du site ; non vérifiable hors téléphone.


## Addendum 29/10/2026 (5e série) — point daté, calage, import de relevés, lecteur de pas

- **Point de la semaine** : `Checkin.day?` (jour du relevé, défaut = dimanche de la semaine, `sundayOf`) ; l'id reste le lundi (`mondayOf(day)`). `checkinStatus(data, today)` → `{done, doneDay, next}` pour la coche et le prochain rendez-vous. `metricSeries` renvoie aussi `day` (les courbes utilisent le jour saisi). `hasContent` ne compte plus `week`/`day`.
- **Calage** : `watchCalibration(data, d)` (capacity.ts) = médiane des rapports « montre ÷ Apogée au jour du relevé » sur les 8 derniers relevés (efforts et ajusteur de forme recalculés à la date du relevé, `rawRiegel`) ; `racePredictions(..., { calibration })` et `capacityHistory` l'utilisent (même coefficient sur toute la courbe). Bornes 0,6–1,6.
- **Calories (histogramme)** : jetons `--chart-kcal-active` / `--chart-kcal-rest` (clair et sombre).
- **Import de relevés Garmin** : `src/domain/garminGraph.ts` (`apogee-garmin/1`, listes `energy` = jour, totalKcal, restKcal, steps, floors ; `predictions` = jour + 4 temps). `mergeGarminGraph` n'écrase rien : jour absent → créé (actives = total − repos) ; jour présent → seuls les champs vides sont comblés ; fiche de semaine absente → créée avec le relevé le plus tardif de la semaine. `importGarminGraph` (backup.ts) ; `readJsonFile` renvoie `kind: 'garmin'` (Paramètres et Accueil).
- **Lecteur Health Connect** : `readAll(..., page)` ; pas et étages lus par pages de 300 et tranches de 7 jours ; si la lecture détaillée échoue, repli sur `aggregateGroupByPeriod` (mêmes sources) ; `readDailyActivity` répond `version: 3` avec `errors[]` (aussi dans `healthProbe`) ; `diagnoseGarmin` renvoie par type `error`, `agg` (total du jour par Health Connect) et `stepsError`. `healthSync` accepte `version >= 2`.

- **Suite 29/10** : `checkinStatus` → `{done, due, next}` (fait si le point du dernier dimanche ou de la semaine en cours existe). `readDailyActivity` lit les pas par `aggregateGroupByPeriod` (la lecture détaillée de `StepsRecord` échoue si une mesure vaut 0) et les étages par mesures (repli sur l'agrégat) ; `diagnoseGarmin` ajoute `mod` (dernière écriture par jour, `metadata.lastModifiedTime`), `stepsOrigins`. FIT : `FitStep.notes` (champ 8 du message `workout_step`, 50 octets), `stepNote(b)` = 5 premiers mots de la consigne du bloc ou de son libellé. Courbes de la montre : `WatchTrend` sur les jours de la fenêtre commune (`usePeriod`, `useDaySel`), `MetricChart holdLast`.
- **Journal (29/10)** : `journalMemo` (Sessions.tsx) mémorise période (`usePeriod(span, offset)`), filtre, recherche et défilement quand on ouvre le détail d'une séance ; restauré au retour, une visite neuve repart de zéro.

## Addendum 29/10/2026 (soir) — corrections d'un jour, menu +, rappel du dimanche

- **Prédictions de course supprimées** : `racePredictions`, `watchCalibration`, `PredictionsCard` et leurs tests sont retirés ; l'addendum « Calage » ci-dessus est caduc. Les champs `pred*Sec` du point de la semaine restent (courbes de capacité de la montre, import `apogee-garmin/1`).
- **Correction d'un jour** : `EnergyDay.edited?: ('steps'|'floors'|'kcal')[]`. `saveEnergyDay(day, {steps, floors, activeKcal, totalKcal})` écrit et marque ; `resetEnergyDay(day, parts)` vide les parties (reprises dans Health Connect à la prochaine lecture). `ingestEnergy` ne réécrit jamais une partie marquée ; `dayEnergy` prend alors actives et total tels quels (`restHow: 'manual'`, repos = total − actives, sans calage de Profil). `EnergyEditSheet` (Wellness.tsx) sert les cartes Calories (`kcal`) et Pas et étages (`steps`, `floors`) ; `EnergyDaySheet` (`?sheet=jour&date=`) sert le menu +.
- **Menu +** : « Point de la semaine » → `/progression/capacites?point=1` (la fiche s'ouvre une fois, l'adresse est nettoyée) ; « Pas, étages, calories » → `?sheet=jour`.
- **Rappel** (`native/notify.ts`) : dimanche 18 h avec le rappel du point de la semaine (2 prochains dimanches, rempli ou non), `prefs.weeklyFixReminder` (défaut actif), route `/progression/sante?ancre=pas-etages`.

## Addendum 29/10/2026 (nuit) — éditeur de jour, point de la semaine sur l'Accueil, import correctif

- **Éditeur de jour** (`screens/dayfix.tsx`, `useDayFix(day, parts, pick)`) : pas, étages, calories (`saveEnergyDay`) et sommeil (`saveSleepNight`) ; seules les valeurs changées sont écrites ; « Rétablir » (`resetEnergyDay`, `resetSleepNight`). Utilisé par `EnergyEditSheet` (cartes Calories, Pas et étages) et par `CheckinSheet`.
- **Point de la semaine** : `CheckinCard` (Wellness.tsx) est tout en bas de l'Accueil ; `CheckinSheet` = relevé daté de la montre + éditeur de jour (avec choix du jour). `?point=1` ouvre la feuille une fois puis nettoie l'adresse. « Saisir / Modifier » sur `Vo2Card` et `CapacitiesTrendsCard` ouvre la même feuille.
- **Rappel** (`native/notify.ts`) : dimanche à `prefs.weeklyReminderHour` (18), 3 prochains dimanches, rempli ou non, route `/accueil?point=1`. `native/weeklyPrompt.ts` : `openWeeklyIfDue()` (au démarrage et au retour au premier plan) ouvre le formulaire une fois par rappel passé (`prefs.weeklyPromptAck` = AAAA-MM-JJTHH du dernier rappel ouvert ; initialisé sans ouvrir à la première exécution ; ignoré si le rappel est coupé ou pendant une interruption qui suspend les rappels).
- **Préférences** : `sessionReminder` + `reminderHour`, `sleepReminder` + `sleepReminderHour`, `weeklyReminder` + `weeklyReminderHour`, `weeklyPromptAck`. Paramètres : section « Calculs » (charge provisoire) et « Rappels et notifications » (APK seulement).
- **Import `apogee-garmin/2`** (`garminGraph.ts`, `correctFromGarmin`) : `energy` (`totalKcal`, `restKcal`, `steps`, `floors`) et `sleep` (`night` = jour du réveil, `durationMin`). Seuils : `FIX_KCAL_TOTAL` 3 % (min 60 kcal), actives 60 kcal, pas 4 % (min 400), étages ≥ 2, nuit ≥ 10 min. Nuit existante : même lever, coucher = lever − durée ; nuit absente : lever à 7 h locale. Les prédictions du fichier ne comblent que des champs vides. Les valeurs écrites sont marquées `edited` (jamais réécrites par `ingestEnergy` ni par la lecture du sommeil).
- **Courbes de capacité** : `DayChart.onRelease` (pointeur relâché ou repris par le défilement) ; la carte rend alors le curseur au dernier jour.
- **Menu +** (`AddSheet`) : deux tuiles (les favoris ont été supprimés le 03/11).

**Addendum 29/10 (fenêtres ciblées)** : `CheckinSheet` accepte `only?: 'vo2' | 'pred'`. Sans `only` : point de la semaine complet (Accueil). Avec `only`, seuls le jour du relevé et le sujet choisi (VO₂max, ou les 4 prédictions) sont affichés ; les autres champs du point de la semaine restent préremplis et conservés à l’enregistrement ; la correction de jour (`useDayFix`) est désactivée. L’écran Charge fusionne Statut et Charge aiguë dans une seule `InfoCard` (une seule `usePeriod`).

**Addendum 29/10 (seuil à double échelle)** : `DayChart` accepte `second: SecondAxis` (deuxième courbe, axe à droite, `invert` pour l’allure) ; les deux axes ont 4 intervalles égaux (`axis4`) pour que les graduations tombent sur les mêmes lignes. `CheckinSheet only="curves"` remplace `'vo2' | 'pred'`. `GraphPrediction` porte aussi `lthrBpm` et `lthPaceSecKm`.

**Addendum 29/10 (stabilité visuelle)** : `DateField` (ui/kit.tsx) = champ date commun (flèches, balayage, calendrier `DatePicker` avec `max`). `DatePicker` remplit toujours 42 cases (6 semaines). `Readout` : valeur et note dans une même ligne (`.valrow`, hauteur minimale fixe). Toute ligne conditionnelle sous un graphe à curseur doit réserver sa place (ex. « Relevé du… »).

**Addendum 29/10 (calendriers en fenêtre)** : `DatePicker` rend un `Popup` (portail, comme `WheelField`) : jour présélectionné, `onChange` seulement avec OK, `onClose` pour Annuler. `useDaySel` renvoie un 3e élément `release` à passer à `onRelease` du `DayChart`.

**Addendum 29/10 (agencement PC)** : onglet Charge = un seul `.dmasonry` (2 colonnes CSS équilibrées) ; onglet Capacités = `.dcols` (2 colonnes explicites `.dcol`, empilées sur téléphone dans le même ordre qu’avant). Chaque carte garde son propre `usePeriod`.

**Addendum 03/11 (VO₂max Garmin, export coach)** : plus aucune VO₂max calculée : `latestVo2max(data, upTo?)` (capacity.ts) lit le dernier point hebdomadaire contenant une VO₂max ; `enduranceScore` la reçoit en paramètre. `garminGraph.ts` : `mergeReadings(data, rows, 'fill' | 'replace')` regroupe par semaine, pour chaque mesure le relevé le plus tardif ; v1 = `fill`, v2 (`correctFromGarmin`) = `replace` (`report.checkinsAdded` / `checkinsFixed`) ; `GraphPrediction.vo2max` arrondie à 0,1 (15–90). `buildDossier` (coach.ts) ajoute `watchReadings` (`latest` avec `readingDay` par mesure, `weekly` 26 semaines, durées en secondes + `…Clock`) et `recentHealth` ; texte `instructions()` complété. Contrat `apogee/1` inchangé (champs additifs).

**Addendum 03/11 (favoris retirés)** : suppression de l'appui long « Ajouter aux favoris », de `FavoritesSheet` (`?sheet=favoris`) et de `templateFromSession`. La collection `templates` ne sert plus qu'aux semaines types ; d'anciens enregistrements `kind 'session'` restent dans les sauvegardes sans effet.

**Addendum 04/11 (APK hors ligne)** : `android-shell/patch-android.mjs` génère `MainActivity.java` : (1) au lancement sans réseau, `LOAD_CACHE_ELSE_NETWORK` puis rechargement de l'URL du serveur ; (2) `watchNetwork()` — `registerDefaultNetworkCallback` met le mode du cache à `LOAD_DEFAULT` avec réseau, `LOAD_CACHE_ELSE_NETWORK` sans ; (3) `guardLoadErrors()` — sous-classe de `BridgeWebViewClient` : sur erreur du cadre principal, un seul nouvel essai depuis le cache, puis page locale « Hors connexion » (réarmé par `onPageFinished` d'une page http). Limite : sans copie en cache (première ouverture hors ligne, cache effacé par Android), l'app ne peut pas s'ouvrir. Test à faire sur téléphone : ouvrir l'app avec réseau, mode avion, fermer l'app, la rouvrir ; puis mode avion pendant que l'app est ouverte et retour depuis les applications récentes.

**Addendum 04/11 (validation de la charge sur 18 séances Garmin)** : comparaison sur la sauvegarde du 04/11 (FC max 205 déclarée, test du 22/10) de la charge calculée par `epocFromSeries` avec la « Exercise Load » Garmin de 18 séances (6 vélos, 5 courses + 1 test VMA, 3 natations, 3 renforcements, 22/10–03/11). Résultat : écart médian 9,7 % ; 10 séances sur 18 à ±10 %, 13 sur 18 à ±20 % ; total 962 contre 1 009 (−4,7 %) ; semaine du 26/10 au 01/11 : 444 contre 453 (−2,1 %). Pas de biais global (écart signé moyen +2 %). Écarts marqués : test VMA du 22/10 (83 contre 140, effort maximal court sous-estimé), vélo du 30/10 (76 contre 52), sortie de 40 min du 25/10 (67 contre 55). Réajustement testé en validation croisée (une séance retirée à la fois) : gain seul 15,6 % d'erreur, gain + exposant 16,9 %, 4 paramètres libres 14 % (exposant et seuil butent sur leurs bornes : instable), facteur vélo ×0,83 11,7 % — mais ce facteur déplace les deux longues sorties en sens opposés (−16 %, +22 %) donc n'est pas retenu. Constantes inchangées. Dénivelé : non calibrable avec ces données (1 seule sortie vallonnée, vélo du 24/10, aucune course en côte ; le dénivelé de Health Connect diffère de celui de Garmin sur les séances courtes, +15 m environ). Il faut des séances vallonnées avec charge Garmin (course ≥ 150 m/h, vélo ≥ 250 m/h) et une séance plate comparable avant d'ajouter un terme de dénivelé.

**Addendum 04/11 (import `apogee-garmin/3` : séances)** : `src/domain/garminSessions.ts` (`correctSessions`, `sessionsMessage`), branché dans `importGarminGraph` (backup.ts) ; la version 3 = la version 2 (énergie, sommeil, relevés) + `sessions: [{ startAt, discipline?, elevationM?, loadGarmin?, label? }]`. La séance de l'appli est retrouvée par son début (à 5 minutes près, même discipline si indiquée). `elevationM` remplace `elevationGainM` (marqué `edited`, donc non réécrit par Health Connect) ; le dénivelé de Health Connect diffère de celui de la montre (+15 m environ sur les courtes sorties, −20 % sur une grande sortie vallonnée). `loadGarmin` ne sert que pour une séance **sans courbe cardiaque exploitable** (moins de 10 points) : `avgHrForLoad` (hr.ts, inverse exact de `epocFromAverage`, FC max courante) en déduit une FC moyenne (1 décimale), enregistrée dans `avgHrBpm` ; la charge passe alors par la méthode « FC moyenne » (`trimp_avg`, estimée) et retombe sur celle de Garmin (< 1,5 point). Une séance avec courbe garde la charge calculée sur la courbe : l'import ne modifie jamais une charge. Idempotent (deuxième passage : tout « déjà conforme »). Limite : la FC estimée est figée à l'import (si la FC max change plus tard, relancer le fichier). Tests : aller-retour `avgHrForLoad`, import v3 (dénivelé, FC estimée, courbe intacte, séance introuvable, idempotence).
**Écarts de charge constatés (04/11, 24 séances)** : sur les 6 vélos ajoutés, Apogée donne 35/46, 134/301, 25/17, 27/37, 11/7 et 107/115 (appli/Garmin). Le vélo du 11/10 (2 h 39, pointes de FC à 206–217) pèse à lui seul 167 points d'écart (total des 24 séances −15 %, −5 % sans lui). Les durées modifiées à la main (15/10, 16/10) gonflent la charge des courtes sorties. Un terme « temps au-dessus de 90 % de la FC max » n'améliore pas nettement l'erreur en validation croisée (18,6 % contre 20,3 %) : modèle inchangé.

**Addendum 04/11 (import `apogee-garmin/3` : identifiant, charge estimée, randonnées)** : une ligne de `sessions` accepte `sessionId` (prioritaire sur `startAt`, nécessaire pour une saisie à la main dont l'heure est un repère à 12:00Z : Étape 3 et 4, saisies d'août) et `loadEstimate` (charge estimée par Apogée quand Garmin n'en donne pas ; `loadGarmin` garde la priorité). Même mécanique : sans courbe cardiaque, `avgHrForLoad` fixe la FC moyenne qui redonne la charge visée ; avec courbe, rien ne change. **Estimation des étapes 5→16** (sans cardiaque, charge Garmin 0) : sur les 5 randonnées dont Garmin donne la charge (Pic Saint-Loup 175, Étape 1 111, 2 35, 3 37, 4 55), la FC « équivalente » (celle qui redonne la charge dans le modèle) suit la vitesse de montée : FC_eq = 78,7 + 0,291 × (D+ / heure), plancher 115 bpm (hors de la plage observée 123–162), puis charge = modèle EPOC à FC moyenne. Le RPE ne l'explique pas (RPE 9 pour des charges Garmin de 35 à 55). Erreur de l'ajustement en validation croisée : environ ±40 % sur 5 points, à prendre comme un ordre de grandeur. Résultat : Étape 5 = 72, 6 = 17, 7 = 23, 8 & 9 = 17, 10 = 52, 11 & 12 = 44, 13 & 14 = 17, 15 & 16 = 17. Le dénivelé stocké est bien le D+ (ascent) : Health Connect (`ElevationGainedRecord`) donne le D+ aussi, mais des valeurs différentes de Garmin (rando : absent ou écart de 1 à 10 %), d'où le remplacement par les valeurs Garmin. Le D− n'est stocké ni affiché nulle part.

**Addendum 04/11 (D− : dénivelé négatif)** : `ActualSession.elevationLossM?: number | null` (optionnel, aucune migration) et champ éditable `'elevationLossM'` (`EditableField`). Health Connect ne fournit pas la descente : le D− vient de la saisie (`ManualInput.descentM`, `parseManualFields`, `editActual`, formulaires « Saisie » et « Modifier la séance », champ affiché pour Course, Vélo et Autre) ou de l'import `apogee-garmin/3` (`descentM` par ligne, mêmes règles que `elevationM`, marqueur `edited` pour une séance de la montre). Affichage : « Dénivelé − » dans le détail de séance (Course et Vélo toujours, Autre si renseigné) et « Descente N m » dans la ligne d'info. Le D− n'entre dans aucun calcul (charge, capacités, VAM) ni dans le cumul de la page Séances. **Comparaison de charge étendue (37 séances Garmin, 04/11)** : médiane des écarts 16,8 %, biais médian −0,7 %, total −13 % ; les courses à FC de pointe 200–203 (18/08, 20/08, 03/09) sont à −33 à −40 %, les sorties faciles (17/10, 20/10) à +28 à +52 %. Réajustement testé sur les 37 séances (4 paramètres) : validation croisée 17,2 % contre 20,4 % pour le modèle actuel, avec un exposant au plafond : gain trop faible pour justifier un changement, **modèle inchangé**.


**Addendum 04/11 (correction de la charge des longues sorties)** : demande de Mathieu après comparaison de 43 séances Garmin (Pic Saint-Loup 109 → 155 pour 175 Garmin, Étape 1 68 → 103 pour 111, Étape 2 22 → 36 pour 35). Cause : (1) le modèle à une seule constante de temps (44,7 min) sature au bout d'environ 2 h alors que Garmin continue d'accumuler sur 3 à 6 h ; (2) les séries stockées sont décimées à ~250 mesures par séance (une mesure toutes les 60–90 s sur 4–6 h) et tout trou de plus de 33 s était comblé à l'intensité moyenne, ce qui lissait les montées. Correction : chaque mesure vaut jusqu'à 120 s et un fond lent linéaire (7,5 % du taux × minutes) s'ajoute à l'effort rapide ; gain 24,8 → 23. Effet : séances de moins d'une heure à ±4 points ; vélos de 2 h 15 à 2 h 40 +10 à +18 points (le vélo du 11/10 passe de 134 à 159 pour 301 Garmin) ; randonnées de 4 à 6 h +40 points. Mesure sur les 43 séances : écart moyen 20,4 %, médiane 17,8 %. Reste sous-estimé : vélo du 11/10 (pointes de FC lissées par la décimation), courses du 18/08, 20/08, 03/09 (−31 à −38 %) ; surestimé : quelques vélos faciles (30/10 : 83 pour 52). Import `apogee-garmin/3` : pour les séances sans courbe, la FC moyenne estimée utilise l'inverse du nouveau modèle, donc la charge visée reste retrouvée exactement. Test : 60 verts (saturation partielle, série espacée ≈ série fine).

**Addendum 04/11 (2e réglage : séances de la semaine type)** : Mathieu veut une charge précise pour courses, natation et vélos longs (les randonnées se corrigent à la main). Sur les 40 séances hors randonnées, le premier réglage (exposant 1,5 + fond lent) donnait 21,4 % d'écart moyen, pire que l'ancien (20,6 %) : il avait été calé pour les randonnées. Les résidus montraient des courses dures sous-estimées de 30–40 % et des sorties faciles surestimées : Garmin pèse plus les efforts durs. Nouveau réglage (ajustement des moindres carrés sur le log du rapport, randonnées à poids 0,25) : exposant 5, seuil 0,195, gain 60, τ 20 min, fond lent 0,165 ; écart moyen 14,9 % (médiane 13,4 %), courses 15 %, vélos 14,5 %, renforcements 4 %. **Natation** : 3/3 sous-estimées (−33 %, −24 %, −18 %) → facteur 1,3 (médiane des rapports) ; n = 3, à revoir avec d'autres natations. Précision restante : ±15 % typique, séance par séance (cause non identifiée : bruit de la FC au poignet, calcul propre à Garmin) ; sous-estimées : vélo du 11/10 (227 pour 301), course du 06/10 (18 pour 27) ; surestimées : course du 09/09 (157 pour 111), 16/08 (146 pour 112). Effet sur l'historique de la sauvegarde (séances à courbe) : courses +16 %, natations +12 %, vélos +1 %, renforcements +7 %. Test : 61 verts (+ facteur natation).

**Addendum 04/11 (10 natations Garmin, confirmation)** : 10 natations avec courbe (23/10, 28/10, 03/11 + 16/08, 23/08, 26/08, 03/09, 13/10, 16/10, 20/10 reçues ce jour) : rapport Garmin ÷ modèle brut médian 1,32 (1,06 à 1,55) → facteur 1,3 confirmé sur 7 séances jamais utilisées pour l'ajuster, écart moyen 10,6 % sur les natations (13,4 % sur les 47 séances hors randonnée). Un décalage de FC de +5 bpm donnerait 10,8 % : même qualité, le facteur est gardé (plus simple). Réajustement complet sur 50 séances (6 paramètres) : 12,2 % sur l'échantillon mais 15,4 % en validation croisée, paramètres qui dérivent (exposant 6,3, seuil 0,075) → surajustement, **modèle conservé**. Autres formes essayées sans gain : FC de réserve (repos 40–60), forme exponentielle. Les 3 natations saisies à la main (02/08, 09/08, 13/08, FC moyenne 146/147/127) retombent à 90/93/32 pour 90/89/35 Garmin avec la correction de moyenne, sans toucher à leur FC. Test : 61 verts.

**Addendum 04/11 (références datées)** : demande de Mathieu — une nouvelle FC max, VMA, CSS ou FTP ne doit jamais changer les séances antérieures. `zoneAt(data, kind, day)` (load.ts) = dernier relevé dont `measuredAt` ≤ jour, sinon le premier relevé. `hrMaxTimeline(data)` → `HrMaxAt` : même règle que `resolveHrMax` évaluée au jour de la séance (relevé déclaré en vigueur, pic soutenu observé **jusqu'à ce jour**, Tanaka à l'âge du jour ; mise en cache par jour) ; exposée dans `LoadContext.hrMaxAt`. `computeSessionLoads` prend la FC max de **chaque séance** à sa date ; idem pour le temps par zone (`weeklyZones`, `loadFocus`, `trainingEffects`, `efficiency`, courbe de la fiche séance) et l'inverse de l'import (`correctSessions` accepte `HrMaxSrc` = nombre ou fonction). Côté prévu : `Derived.refsAt(day)` (`refsAtFn` dans engine.ts) et type `RefsSrc = RefValues | RefsAt` (blocks.ts, `refsFor`) acceptés par `computeLinks`, `plannedLoad`, `forecastLoad`, `comparePlan`, `reviewSession`, `planCompliance` ; les écrans, l'export Excel/FIT et le résumé utilisent `d.refsAt(p.plannedDate)` (`d.refs` reste « aujourd'hui » : Modèles sans date, coach, affichage). Une date future prend la dernière valeur. Sauvegarde de Mathieu : un seul relevé de FC max (205, 22/10) donc aucune charge existante ne change. Tests : 63 verts (+ 2 : charges inchangées après un nouveau relevé de FC max ; références datées).

**Addendum 05/11 (D+ / D− au mètre près)** : les champs « Dénivelé + (m) » et « Dénivelé − (m) » (modifier une séance, saisie manuelle) utilisaient `IntField` à pas de 10 m. Remplacés par `MeterField` (`ui/wheels.tsx`) / `MeterWheel` (`ui/kit.tsx`) : deux colonnes, centaines (0, 100 … 9 000) + 0–99 m, valeur au mètre près, sans liste de 9 000 lignes. Aucun changement de format de donnée (`elevationGainM`, `elevationLossM` en mètres). **APK** : l'APK affiche le site publié (`server.url`), service worker contourné dans l'APK ; un changement d'écran ou de calcul n'exige donc **pas** de réinstaller l'APK (fermer puis rouvrir l'app suffit). Réinstaller seulement si le module natif (Health Connect, notifications), l'écran de lancement ou `MainActivity` changent.

**Addendum 08/11 (cycles de charge)** : sous-catégories d'un bloc de périodisation. `TrainingPhase.cycles?: PhaseCycle[] | null` (optionnel, aucune migration, aucune règle Firestore à changer) ; `PhaseCycle = { kind: 'up' | 'down'; startDate; endDate; label | null }` (montée / descente de la charge). `domain/cycles.ts` : `validateCycles` (codes `CYCLE_DATES_INVERTED`, `CYCLE_OUTSIDE_PHASE`, `CYCLE_OVERLAP`, vérifiés par `validatePhase` seulement si les dates du bloc sont valides), `cycleInfos` (rang dans la série de montées consécutives — une descente interrompt la série ; texte « Montée 2/3 » / « Descente » / nom libre), `cycleColor` (montée : teinte 212° → 276° (bleu → violet) selon le rang, saturation 68 %, clarté 62 % ; une seule montée = bleu ; descente : 140° vert clair), `cycleAt(phases, jour)`, `weeklyCycles(début, fin, n)` (n semaines de montée puis 1 de descente, en boucle, dernière semaine tronquée à la fin du bloc). Affichage : Périodisation (fiche du bloc : puces datées ; frise des cycles sous la frise des blocs ; éditeur « Cycles de charge » avec modèles 2/3/4 + 1 et ajout manuel), calendrier du mois (jour teinté `.mg-day.cyc` = `color-mix(var(--cyc) 26 %, transparent)`, donc pastel en clair comme en sombre ; interruption prioritaire, jour sélectionné prioritaire ; légende des cycles du mois ; bandeau du cycle sous la grille), bandeau de bloc de la semaine (puce du cycle), export Excel (colonne « Cycles de charge »). **Coach** (`apogee/1`, contrat inchangé pour les anciens fichiers) : l'opération `phase` accepte `"cycles": [{kind, startDate, endDate, label}]` — champ absent = on garde les cycles du bloc, `null` ou `[]` = on les efface, sinon la liste REMPLACE ; cycle mal formé (genre inconnu, date illisible) = opération illisible (`malformedCount`) ; cycle hors du bloc / inversé / chevauchant = opération rejetée avec son code. Le dossier exporté (`phases[].cycles`) et `responseContract` (instructions + exemple) les décrivent. Tests : 2 nouveaux (65).

**Addendum 08/11 (cycles : frise plutôt que puces)** : retour de Mathieu — les légendes et listes de puces de cycles donnaient trop d'informations. Remplacées par `ui/cycleStrip.tsx` (`CycleStrip`) : une seule bande fine graduée en jours, un segment coloré par cycle (étiquette courte : rang de la montée 1, 2, 3… ; « ↓ » pour une descente ; « ↑ » pour une montée seule), repère du jour. Utilisée dans la fiche de chaque bloc (sur ses dates), sous la frise globale des blocs (version fine, sans étiquettes, sans légende) et sous la grille du mois (sur les jours du mois, avec le jour sélectionné marqué et, en dessous, une ligne discrète « Bloc · Montée 2/3 »). Les jours teintés du calendrier du mois sont conservés. Le nom complet du cycle reste dans l'info-bulle (`title`) et `aria-label`.

## Addendum 10/11/2026 — Karvonen et bilan de séance
- `hr.ts` : `EPOC_REF_REST_RATIO = 0.26`, `usableRest` (30–100 bpm), `restOrRef(hrMax, rest)`, `reserveFraction(bpm, hrMax, rest)`, `equivIntensity = 0.26 + réserve × 0.74` (identique à FC ÷ FC max quand FC repos = 0,26 × FC max), `bpmFromEquiv`. `epocFromSeries/epocFromAverage/avgHrForLoad` prennent `hrRestBpm` (défaut `null` = repos de référence) ; les constantes du modèle d'effort ne changent pas.
- `zones.ts` : `zoneIndex/zoneTimes(…, hrRest)` Karvonen (bornes 60/70/80/90 % de la réserve), `zoneEdgesBpm`, `zoneRanges` → `{lo,hi}[]` ; `weeklyZones(…, restAt)`.
- `load.ts` : `restAtFn(data)` (médiane glissante 14 j de `data.resting`, 30–100 bpm) ; `LoadContext.restAt(day)` ; `computeSessionLoads` l'applique par séance. `garminSessions.correctSessions(data, rows, hrMax, restAt?)` et `data/backup.ts` le transmettent (la charge Garmin retrouvée doit utiliser le même repos que le calcul).
- `loadStatus.ts` : `ZONE_LOAD_WEIGHT` = taux EPOC aux milieux de zone (réserve 0,55…0,95 → équivalent) ; `records.ts` : `EF_BAND = [0.5, 0.8]`, `EF_BAND_BIKE = [0.4, 0.8]` en fractions de réserve ; `capacity.ts` : anaérobie = temps en Z5 Karvonen.
- `sessionStats.ts` (nouveau, pur) : `intensityMinutes` (modérées 40–59 % de la réserve, soutenues ≥ 60 %, total = modérées + 2 × soutenues), `primaryBenefit` (règle d'Apogée : anaérobie ≥ 2 → anaérobie ; poids de charge Z5 ≥ 40 % → VO₂max ; Z4+Z5 ≥ 40 % → seuil ; Z3+ ≥ 50 % → tempo ; sinon récupération < 2,5 ≤ base), `speedStats` (vitesse max médiane de 3 ; temps en mouvement ≥ 0,5 m/s si pas médian ≤ 20 s), `distanceCurve/distanceAt`, `rangeStats(pts, from, to, cap)` (moyenne pondérée par la durée), `hrView`.
- UI : `ui/sessionChart.tsx` (`SessionChart` : événements pointeur, `touch-action: pan-y`, écouteurs tactiles non passifs qui bloquent ≥ 2 doigts ; `ChartPanel` : plein écran `.schart-full`, rotation CSS de 90° si portrait avec conversion des coordonnées) ; `ui/zoneviz.tsx` (`ZoneScale`, `ZoneRows`, `TeGauge`) ; `screens/SessionDetail.tsx` (`SessionAnalysis`) inséré dans `ReviewScreen` après l'effet d'entraînement ; `stats.periodTotals(data, from, to)` (secondes et mètres par discipline, distance du renforcement exclue) pour le sélecteur de Statistiques.
- Tests : 67 (zones Karvonen, intensité équivalente = identité au repos de référence, plage/minutes d'intensité/vitesse/distance, import Garmin avec `restAtFn`).

## Addendum 10/11/2026 (soir) — tours, intervalles, FC de repos, ordre du bilan
- `domain/plannedSteps.ts` : `timedSteps(blocks)` (étapes à plat, `SET` en `REPEAT` déroulés ; `null` si une étape n'est pas au temps, si un SET est AMRAP/EVERY, ou plus de 80 étapes) ; `validEdit`/`applyEdit(étapes, modif)` ; `overlaySteps(planned, début, durée réelle, vitesse, FC, distance, discipline, modif?)` (aucune tolérance de durée : séance plus longue = toutes les étapes prévues, plus courte = étapes écartées / dernière tronquée) : découpe la courbe réelle à partir du début de la séance, durée/distance (`distanceCurve`)/vitesse/FC moyenne et max de chaque étape, rang par nature (Effort 1, 2…). Remplace la détection automatique (Otsu) et les tours au km, retirés le 10/11.
- `SessionSeries.laps?: [début s, fin s, longueur m|null][]` et `segments?: [début, fin, type HC, répétitions][]` (champs optionnels, aucune règle Firestore à changer).
- `health.ts` : `NativeSession.distances/laps/segments` ; `speedFromDistances` (vitesse de chaque intervalle de distance, pauses à vitesse nulle) utilisée si la vitesse reçue a moins de 20 mesures ; `ingest` complète une séance connue non modifiée quand vitesse, tours ou séries manquaient (`extras`).
- Plugin Kotlin (`ApogeeHealthPlugin.readSessions`) : lit `DistanceRecord` (seulement si pas de vitesse), `ExerciseSessionRecord.laps` et `.segments` (Health Connect 1.1.0-alpha10), répond `version: 3` ; `healthSync` relit 120 jours de séances une seule fois (`Prefs.healthLapScan`).
- UI : carte « Tours et intervalles » (`SessionDetail`, onglets Intervalles (étapes du prévu) / Tours montre / Séries selon les données ; absente sinon) ; `SessionChart` : au relâchement des doigts (tactile) la sélection et le curseur disparaissent ; `SessionAnalysis` accepte des `children` rendus après les statistiques (l'écran choisit l'ordre) ; `RestingCard` (`Analysis.tsx`, `RESTING_FROM = 2026-07-31`) dans `HealthScreen` ; `SessionChart` : aire toujours sous la courbe ; `TeGauge` : bleu 30 % → 60 % → plein, vert, ambre, rouge.
- Tests : 69 (dont superposition des étapes prévues).

## Addendum 11/11/2026 — intervalles modifiables
- `ActualSession.stepsEdit?: {i, sec}[] | null` (`i` = rang de l'étape dans le prévu aplati, `sec` = durée, 0 = retirée ; l'ordre du tableau = l'ordre affiché). Ignorée si elle ne colle plus au prévu (`validEdit`). Action `setStepsEdit(id, edit|null)`. UI : crayon en haut à droite de « Tours et intervalles » → `screens/StepsEditor.tsx` (`DurationField` par étape, appui long `useLongPress` puis glisser pour réordonner, total des étapes vs durée de la séance, Enregistrer / Annuler / Revenir au prévu). `RestingCard` : en-tête chiffré supprimé.
- Export coach (`coach.ts`, `sessionDetail`) : chaque séance de `recentActualSessions` porte en plus `maxHrBpm`, `avgPaceSec`/`avgSpeedKmh`, `hrZones` (secondes par zone Karvonen + bornes bpm), `plannedStepResults` (résultat réel de chaque étape du prévu rattaché, via `overlaySteps` avec la correction `stepsEdit`), `stepsEditedByAthlete`, `watchLaps`. Champs additifs : `schemaVersion` reste `apogee/1`. Consignes du contrat complétées. Sauvegarde JSON : 18 collections, test d'aller-retour ; hors sauvegarde : réglages de l'appareil (`apogee:prefs`, thème, langue). Excel : synthèse de lecture, pas de restauration. Tests : 70.

## Addendum 11/11/2026 (soir) — alimentation
- **Collections** `foods` (produit de l'athlète : `base` = id du produit par défaut qu'il remplace ; `hidden` = masque un défaut ; `category`, `name`, `unit`, `massG`, `liquid`, `kcal100`, `carbs100`, `protein100`, `salt100` (g de sel /100), `caffeineMg`, `mixed`) et `nutri` (id `main` = `{caffeine}` ; id = id d'une séance prévue = `{hot, intensity, bells:{meal|caf|after → {startMin}}}`). Ajoutées à `COLLECTIONS` : sauvegarde JSON, synchronisation et règles Firestore (`users/{uid}/{document=**}`) sans changement. `Prefs` : `nutriMode` (off|all|chosen), `nutriHour` (7), `nutriAfter` (rappels « après » déjà programmés : évite les doublons).
- `domain/foods.ts` : `DEFAULT_FOODS` (valeurs pour 100 g / 100 ml, portion = `massG` ; 1 g de sel = 393 mg de sodium), `CATEGORIES`, `resolveBank(data)` (défauts non masqués + produits de l'athlète en premier), `carbsOf/proteinOf/sodiumOf/kcalOf/mlOf`.
- `domain/nutrition.ts` : `estimateIntensity` (cibles → structure → titre → défaut), `buildNutrition(input, bank)` → `NutriPlan` (`before/during/after`, `events` datés en minutes depuis le début de la séance, `during.shopping`, `notes`), `nutritionForSession(data, refs, planned, bank, today)` (durée = `estimateDuration`, poids = dernière pesée, jours avant la course, séance du jour ou du lendemain). Règles du guide (pour 75 kg, proportionnelles au poids sinon) : avant 30–40 g (45–60 min avant) pour 45–60 min, 75–100 g (2 h avant) pour 60–90 min, 100–150 g (2–3 h avant) pour 90–150 min, 150 g (3 h avant) au-delà, 375–750 ml d'eau 2–4 h avant dès 60 min ; pendant rien sous 45–60 min, 30 g/h pour 60–90 min, 40–60 (course) ou 50–75 g/h (vélo) pour 90–150 min, jusqu'à 60–90 g/h au-delà (course plafonnée à 60), natation 20–30 g/h dès 60 min ; boisson 400–800 ml/h (600–800 si chaud) ; sodium 300–600 mg/h dès 2 h (500–800 à vélo dès 3 h, +200 si chaud) ; après 1,0–1,2 g/kg/h pendant 4 h si reprise rapide, sinon repas dans les 2 h ; protéines après la musculation; plafond digestif 60–65 g/h à vélo (progression jusqu'à la course) ; choix des produits par `fill()` (quantités entières, demi-portions pour barre et banane, plafonds par produit, pas de double féculent). Tout est recalculé à l'affichage.
- UI : `screens/Nutrition.tsx` (`NutritionCard`, `Timeline` SVG, cloche → `BellSheet`), insérée après « Sur la montre » dans `PlannedDetailScreen` ; `screens/FoodBank.tsx` (route `/parametres/alimentation`) ; Paramètres › Rappels (mode, heure par défaut). Cloches visibles seulement dans l'APK.
- `native/notify.ts` : « avant » = heure par défaut ou `startMin + atMin` si l'athlète a donné l'heure de séance ; « après » = séance réalisée liée, reçue depuis moins de 3 h, à `fin + 5 min` ou tout de suite si déjà passée (`nutriAfter` garde l'heure pour ne pas répéter). `onPrefsChange` reprogramme à chaque changement de réglage.
- Tests : 73 (banque et produit de l'athlète, plans vélo / natation / muscu / course facile, caféine, chaud, plafond, intensité, textes).

## Addendum 11/11/2026 (soir, 2) — alimentation v2
- `Nutri` : séance prévue → `edits?: Record<idMoment, {foodId, qty}[]>` (aliments de l'athlète à la place du calcul ; `setNutriEdit(plannedId, idMoment | null, liste | null)`). Réglages (`main`) → `diet?: string[]` (lactose, gluten, meat, egg ; `DIET_EXCLUDES` dans `foods.ts` retire des produits par défaut dans `resolveBank`), `favorites?: string[]` (marque `BankFood.fav`, choisi en premier : `own()` et `solids()` du moteur), `recovery?: 'full'|'light'`, `detail?: 'simple'|'full'`.
- Moteur : `NutriInput.edits/recovery` ; moments `b-meal`, `d-drink`/`d-water` (quantités **par heure**), `d-<min>` (prises), `a-prot`, `a-meal`, `a-fast` (récupération rapide en une ligne, `times` = 4 ou 2) ; les moments modifiés portent `edited` et les totaux « pendant » (glucides/h, sodium/h, liste à emporter) sont recalculés. `checkPlan(plan)` → `Check[]` (`state` ok/low/high : < 88 % du bas de la fourchette = low, > 115 % du haut = high) et `phaseState`. `fillProtein` choisit le produit le plus proche du reste à couvrir (protéines déjà apportées par les glucides déduites). Les prises vides ne sont plus créées.
- UI : `screens/Nutrition.tsx` (frise `PhaseBlock`/`Node`/`FoodChip`, `EditorSheet`, intensité Facile / Modérée / Intense, `whenText`), pictogrammes `f-*` dans `ui/icons.tsx` (Lucide) via `foodIcon`, styles `.nphase/.nnode/.nchip/.nico` ; `screens/FoodBank.tsx` (préférences, cœur favori). Aide : rubrique `nutrition` dans `help-content.ts`.
- Tests : 74.

## Addendum 12/11/2026 — alimentation v3
- `foods.ts` : `resolveBank(data, all = false)` — favoris exclusifs (plus catégorie `salt`) dès qu'un favori existe ; `all` renvoie toute la banque (écran Banque, icônes, retrouver les produits choisis à la main).
- `nutrition.ts` : `pickIn(range)` (bas / milieu / haut selon facile / modérée / intense) pour glucides avant et pendant ; `buildNutrition(i, bank, lookup = bank)` (`lookup` = banque entière pour les modifications de l'athlète) ; moment `<phase>-nofav` quand aucun favori ne permet de composer un temps ; texte `a-fluid` sans pesée ; poids de `nutritionForSession` = dernière pesée `day <= plannedDate` (à défaut la plus ancienne) ; `weekShopping(data, refsAt, bank, monday, today, done)` → lignes `ShopLine` (solides arrondis au-dessus, liquides en ml / L, sel en g), séances à venir et non faites.
- UI : `Calendar.tsx` (trois `icon-btn` + pastille du nombre d'interruptions), `Shopping.tsx` (`ShoppingSheet` avec flèches et glissement), `Nutrition.tsx` (en-tête sur une ligne, `Info` unique, `--d-STRENGTH` / `--d-STRENGTH-bg` pour « Pendant »), `FoodBank.tsx` (Favoris, `Disclosure` « Tous les produits », catégorie et favori dans `FoodSheet`). `Nutri.recovery` n'est plus réglé dans l'interface (champ conservé, défaut complet).
- Tests : 75.
- Correctif 11/11 : `nutritionForSession(..., done)` — `laterToday` = séance non faite rangée **après** celle-ci dans le même jour ; `ShoppingSheet` en `Sheet full` (navigation dans `head`) ; flèche « retour à cette semaine » dans `Calendar.tsx`.
- Correctifs 11/11 (nuit) : `aHours = recovery === 'full' ? 4 : 2` (2 h par défaut) ; `CalendarWeekScreen` écrit `week` dans `history.state` et le relit au retour ; `Settings.tsx` sans légendes.
- 12/11 : `piecesOf(x)` (unité « N pièces » → pièces), `scaleIntake`, `qtyText`/`intakeText` en pièces ; `Node` affiche les moments à répétition (`times`) en totaux et le total des boissons par séance ; `Shopping.tsx` utilise `piecesOf`. Tests : 76.


**Addendum 12/11/2026 (liste de courses vérifiable).** `ShopLine.parts: {plannedId, day, qty, ml, grams}[]` (une entrée par séance, avant arrondi) et `weekShopping(...).used: {plannedId, day}[]`. `Shopping.tsx` : en-tête dépliable des séances comptées, lignes dépliables (détail par séance). Invariant testé : `units = ceil(Σ parts.qty − 0,001)`.


**Addendum 13/11/2026.** `nutrition.ts` : `chokeRisk(food)` (regex sur le nom, exclut ces produits des prises pendant) ; `BIKE_CARRY_ML = 1600` (boisson vélo : `carryPerH = floor(1600 / h / 50) × 50`, note si inférieur au minimum horaire) ; ordre des solides pendant : barre, gel, (vélo : banane, pâte, bonbon) ; vélo : `slotsPerH = 2`, première prise à 20 min, barres jusqu'à 3/h (`firstShare = 1`) ; `fillWithHoney(target, list, max, share, opts)` (pain : 1–4 portions, miel : 1–6, ratio miel/pain ≥ 1,2 visé à 2 ; miel seul si `pairT < carbs(pain) + 1,6 × carbs(miel)`) utilisé pour `b-meal`, `a-meal`, `a-fast` ; `a-meal` : protéines pré-calculées pour décompter leurs glucides. Suppression de `domain/forecast.ts` et de `ForecastCard` ; `FormDetail` (ex-`FormDetailCard`) rendu dans la carte « Forme de fond, fatigue et fraîcheur » vue Forme du jour.

**Addendum 14/11/2026 — plan de séance, quantités fines, enchaînements.** `domain/planTimeline.ts` : `planTimeline(p, refs)` met la séance à plat (séries déroulées, max 400 segments ; durée inconnue dessinée 120 s) → `TlSeg {kind, disc, startS, durS, level, rep…}` ; `brickLegs(tl)` regroupe les segments de même discipline séparés par les transitions. `ui/planTimeline.tsx` : `PlanTimelinePanel` (page de la séance prévue, après la carte d'en-tête), `LegStrip` (bandeau des jambes dans `PlannedRow`). `foods.ts` : `stepOf` (pas de la plus petite part, `Food.step` prioritaire), `fracText` (¼ ½ ¾), `mlOf` (un gel n'est pas une boisson). `nutrition.ts` : `fill` arrondit au pas puis affine ; créneaux `unitOf = min(1, step)` ; **`NutriInput.legs: BrickLeg[]`** : si ≥ 2 jambes, le « pendant » du plan d'ensemble est remplacé par celui de chaque jambe vélo/course (`buildNutrition` récursif, `discipline` de la jambe, sans édition), événements préfixés `L<k>-`, `atMin` décalé de `round(startMin)`, `leg` et `legMin` (durée pour les quantités « par heure ») ; notes du pendant via `NutriPlan.duringNotes` ; totaux fusionnés (courses, glucides/h pondérés par la durée) ; les choix de l'athlète s'appliquent ensuite (`hoursOf(e) = (legMin ?? D)/60`). `nutritionForSession` : pour un BRICK la durée est celle de la frise (transitions comprises) ; plan nul si une jambe vélo/course n'a pas de durée estimable. `fit.ts` : BRICK → un fichier par jambe, nom « k/n discipline titre », transition suivante (`label` + durée) ajoutée aux notes de la dernière étape (≤ 49 car.) ; `exportFit.ts` ajoute un avertissement « fichiers numérotés ». `stats.ts` `disciplineStats('BRICK')` : groupes par union (paires confirmées + séances rattachées à un BRICK prévu), `totals.sessions` et barres = nombre de groupes, `longestSeconds` = somme des jambes.

**Addendum 15/11/2026 — audit des exports et imports.** Sauvegarde JSON (`apogee-backup/1`) : pilotée par `COLLECTIONS` (20, dont `foods` et `nutri`), donc complète par construction ; test d'aller-retour. Réglages propres à l'appareil (`apogee:prefs`, thème, langue) hors sauvegarde, par choix. **Dossier coach** (`apogee/1`, additif, toujours lisible par un coach qui ne connaît que l'ancienne version) : `race` donne aussi `targetSwim/Bike/Run/TransitionSeconds`, `targetRevisedAt`, `notes` ; `loadSummary.dayForm` ; section `nutrition` (réglages + règles de l'app) ; chaque séance prévue à venir porte `estimated` (durée et distance déduites des blocs), `legs` (BRICK : jambes avec minute de départ, transitions comprises) et `fueling` (alimentation calculée) ; les consignes décrivent un BRICK (discipline sur chaque bloc, `TRANSITION` chronométrée avec `label`, unités par jambe, export Garmin par jambe) ; l'exemple du contrat contient un BRICK. **Excel** : 5 onglets ajoutés (voir §4.8). `blocksSummary` écrit la discipline d'une jambe et les transitions. `docs/coach-context-apogee-1.md` réécrit (BRICK, nutrition, champs du dossier, §6) : à redéposer dans le projet Claude coach.

## Addendum 03/12/2026
- **Stats de plage** (`domain/sessionStats.ts`) : `rangeStats` pondéré par recouvrement ; `speedScale(curve, totalDist)` recale la vitesse ; allure d'une plage = inverse de la vitesse moyenne (moyenne harmonique), prop `harmonic` de `SessionChart`/`ChartPanel`.
- **Étages** : plus lus ni exportés ni affichés (champs `floors` ignorés à la lecture, anciennes sauvegardes acceptées). Pas = agrégat Health Connect ; kcal actives = total − `Athlete.restKcal`.
- **Roulettes** (`ui/kit.tsx`) : `DistWheel({value,onChange,label,hiMax=99,loStep=5})`, `MeterWheel` avec `unit`. Natation `loStep` 25.
- **Nutrition** : `ALTERNATE_MIN=90` ; alternance barre/gel quand durée ≥ 90 min et reste ≥ 25 g (`barGelFirst`). `Nutri.times` = `{[eventId]: minutes}` appliqué avant le tri final ; prises ajoutées par l'athlète = ids `d-<min>` (brique : `L<k>-d-<min>`). `NutriInput.times`. Exports du moteur : `slotId, slotMinute, slotLeg, hourlyCarbs, suggestSlotMin`.
- **Actions** (`data/actions.ts`) : `setNutriEdits(id, edits)`, `setNutriTime(id, eventId, min)`, `setNutriEdit(id,null,null)` vide edits et times.
- **UI** : `screens/NutritionEditor.tsx` (feuille d'édition) ; styles `.ned-*` ; `planTimeline.tsx` : `same()` pour désélection.

## Addendum 03/12/2026 (soir)
- `ActivityTiles` : 4 tuiles (pas `--chart-4`, calories `--chart-1`, sommeil `--info` via `data.sleep[today]`, rapport de charge) ; grille 2 × 2.
- `NutritionEditor.tsx` : `Panel({p, sh?, ro?, onBell?, bells?})` ; exports `NutritionEditor` (feuille, `ro=false`) et `NutritionView` (corps seul, `ro=true` : pas de −/+/corbeille/ajout/roulettes, liste des prises à la place de la fiche d'édition ; en `ro` les repas affichent aussi les événements texte). `Nutrition.tsx` : la carte rend `<NutritionView>` ; `PhaseBlock`, `Node`, `StateBadge`, `CheckLine` et le CSS `.ntl/.nphase/.nhead/.nname/.nstate/.nlist/.nnode/.ntime` supprimés. `Nutri.detail` n'est plus lu.

## Lot du 10/12/2026 (interface)

- **Titre d'une séance réalisée** : dérivé, jamais stocké. `domain/links.linkedTitle(data, links, actualId)` renvoie le titre de la séance prévue rattachée ; `ui/useLabel.useActualLabel()` = `sessionLabel(s, linkedTitle(...))`, avec l'ordre titre propre > titre de la séance prévue > sous-sport > discipline. Utilisé par l'Accueil, le Journal (ligne, bilan, recherche), le Coach et la feuille de la séance.
- **Graphique plein écran** (`ui/sessionChart.tsx`, `ChartPanel`) : ouverture = `history.pushState({depth+1, chartFull})` ; `popstate` ferme le plein écran seulement ; le bouton Fermer appelle `history.back()`.
- **Point de la semaine** : « Modifier » navigue vers `/progression/capacites?saisir=1&ancre=courbes-capacite` ; `CapacitiesTrendsCard` consomme `saisir` une seule fois (remplace l'URL) puis ouvre `CheckinSheet only="curves"`.
- **Éditeur d'alimentation** (`NutritionEditor.tsx`, `IntakeLine`) : appui long (420 ms, mouvement < 10 px) sur une prise = déplacement ; capture du pointeur, pas de 5 min, borné au tronçon de l'enchaînement, défilement automatique à ≤ 48 px des bords, pose au relâchement (`moveSlot`, fusion si l'heure est occupée), guide vertical + bulle d'heure ; `touch-action: none` sur les prises. Un clic en dehors des boutons, champs, fiche et prises désélectionne. − / + (`stepSlot`) sautent par-dessus une prise voisine au lieu de fusionner.
- **Alertes** : `MISSED_SESSIONS` supprimée (code, texte, lien, aide). **Interruptions** : deux vues À venir (défaut, fin ≥ aujourd'hui) / Passées. **En-tête Accueil** : logo + « apogée » sur téléphone (`AppHeader brand`), titre sur ordinateur (le logo est dans la barre latérale).
- **En-tête** (`AppHeader`, kit.tsx / app.css) : `position: sticky; top: 0`, barre de 56 px, hauteur invariante ; `.compact` (défilement ≥ 20 px) = ombre fine + `transform: scale(.86)` du titre (`transform-origin: left`, courbe `cubic-bezier(.34,1.56,.64,1)`, 0,45 s). Plus de ligne d'état (`useUpdatedText` ne sert plus qu'au pied de la barre latérale, sans « Montre lue »).
