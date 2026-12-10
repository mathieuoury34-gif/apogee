// Nom affiché d'une séance réalisée : son titre, sinon celui de la séance prévue à laquelle elle est rattachée.
import { useCalc } from '../data/store';
import { linkedTitle } from '../domain/links';
import type { ActualSession } from '../domain/types';
import { sessionLabel } from './format';

export function useActualLabel(): (s: ActualSession) => string {
  const { data, d } = useCalc();
  return (s) => sessionLabel(s, linkedTitle(data, d.links, s.id));
}
