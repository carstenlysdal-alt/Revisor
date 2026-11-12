import type { BilagsAnalyse, PosteringForslag } from '../../src/types';
import type { RaaBilagsAnalyse, RaaPosteringForslag } from './skema';
import { rensFelt, rensProsa } from './rens';

/**
 * Renser et validt udtræk, før det når grænsefladen.
 *
 * Reglen gælder alle felter, ikke kun dem der vises som prosa. Modellen
 * formaterer et hvervgivernavn lige så upålideligt som et afsnit brødtekst,
 * og et felt med fed skrift eller anførselstegn omkring hele værdien skal
 * ellers rettes manuelt hver eneste gang.
 */
const rensGruppe = <T>(gruppe: T | undefined): T | undefined => {
  if (!gruppe) return undefined;
  const ud: Record<string, { vaerdi: unknown; sikkerhed: number }> = {};

  for (const [navn, felt] of Object.entries(
    gruppe as Record<string, { vaerdi: unknown; sikkerhed: number }>
  )) {
    const vaerdi =
      typeof felt?.vaerdi === 'string' ? rensFelt(felt.vaerdi) || null : felt?.vaerdi ?? null;
    ud[navn] = { vaerdi, sikkerhed: felt?.sikkerhed ?? 0 };
  }

  return ud as T;
};

export function rensAnalyse(raa: RaaBilagsAnalyse): BilagsAnalyse {
  return {
    klassifikation: raa.klassifikation,
    sikkerhed: raa.sikkerhed,
    resume: rensProsa(raa.resume),
    revisorNotat: rensProsa(raa.revisorNotat),
    job: rensGruppe(raa.job),
    fradrag: rensGruppe(raa.fradrag),
    investering: rensGruppe(raa.investering),
  } as BilagsAnalyse;
}

export function rensPosteringForslag(raa: RaaPosteringForslag): PosteringForslag {
  return {
    klassifikation: raa.klassifikation,
    besked: rensProsa(raa.besked),
    ...(raa.bilagBehov ? { bilagBehov: raa.bilagBehov } : {}),
    job: rensGruppe(raa.job),
    fradrag: rensGruppe(raa.fradrag),
    investering: rensGruppe(raa.investering),
  } as PosteringForslag;
}

/**
 * Finder ud af, om der skal spørges til et bilag, og hvad udgiften hedder.
 *
 * En udgift (fradrag eller investering) har altid et bilag, så dér spørges der
 * altid. På et job spørges der kun, når brugeren selv nævner en udgift ved
 * siden af honoraret: parkering, frokost, udlæg og lignende. Modellen
 * markerer det selv, men en glemt markering må ikke betyde, at bilaget aldrig
 * bliver spurgt til. En negation lige før ordet ("ingen parkering", "gratis
 * frokost") tæller ikke.
 */
const IKKE_FORAN = '(?<!\\b(?:ingen|uden|gratis|ikke)\\s)';
const UDGIFTSORD = new RegExp(
  `${IKKE_FORAN}\\b(parkering\\w*|p-?billet\\w*|p-?afgift\\w*|parkeret|parkerede|frokost\\w*|morgenmad|middag\\w*|aftensmad|broafgift\\w*|taxa\\w*|færge\\w*|udlæg\\w*|udlaeg\\w*|lagt\\s+(?:selv\\s+)?ud|lagde\\s+(?:selv\\s+)?ud|udlagt|forstrakt)\\b`,
  'i'
);

const UDGIFTSNAVN: [RegExp, string][] = [
  [/^(?:parker|p-?billet|p-?afgift)/i, 'parkering'],
  [/^frokost/i, 'frokost'],
  [/^(?:morgenmad|middag|aftensmad)/i, 'mad'],
  [/^broafgift/i, 'broafgift'],
  [/^taxa/i, 'taxa'],
  [/^færge/i, 'færge'],
];

export function opdagBilagBehov(tekst: string | undefined | null): string | null {
  if (!tekst) return null;
  const fund = UDGIFTSORD.exec(tekst)?.[1];
  if (!fund) return null;
  return UDGIFTSNAVN.find(([m]) => m.test(fund))?.[1] ?? 'udlæg';
}

export function bilagBehovForForslag(
  forslag: PosteringForslag,
  brugerbesked: string | undefined | null
): string | null {
  if (forslag.bilagBehov) return forslag.bilagBehov;
  if (forslag.klassifikation === 'FRADRAG') {
    return forslag.fradrag?.beskrivelse?.vaerdi?.toString().trim() || 'udgiften';
  }
  if (forslag.klassifikation === 'INVESTERING') {
    return forslag.investering?.titel?.vaerdi?.toString().trim() || 'indkøbet';
  }
  return opdagBilagBehov(brugerbesked);
}

/**
 * Et job uden booker får brugerens faste booker fra profilen. Det sker her og
 * ikke kun i prompten, så standarden altid er der, og kortet kan mærke den
 * som standard, så den er let at fjerne, hvis den ikke passer.
 */
export function paafoerStandardBooker(
  forslag: PosteringForslag,
  fastBooker: string | undefined | null
): PosteringForslag {
  const standard = fastBooker?.trim();
  if (!standard || forslag.klassifikation !== 'JOB') return forslag;
  if (forslag.job?.booker?.vaerdi) return forslag;
  return {
    ...forslag,
    job: {
      ...(forslag.job ?? {}),
      booker: { vaerdi: standard, sikkerhed: 0.9 },
    } as PosteringForslag['job'],
  };
}

export function navnForForslag(forslag: PosteringForslag): string {
  return (
    forslag.job?.hvervgiver?.vaerdi ||
    forslag.fradrag?.beskrivelse?.vaerdi ||
    forslag.investering?.titel?.vaerdi ||
    'posteringen'
  );
}

/**
 * Fletter et nyt forslag ind over et eksisterende aktivt forslag.
 * Hvis modellen kun returnerer de felter, brugeren lige har rettet/tilføjet,
 * bevares de eksisterende felter (fx hvervgiver og honorar).
 */
export function fletForslag(
  eksisterende: PosteringForslag | null | undefined,
  nyt: PosteringForslag
): PosteringForslag {
  if (!eksisterende || eksisterende.klassifikation !== nyt.klassifikation) {
    return nyt;
  }

  const fletGruppe = <T extends object>(
    gamle?: T,
    nye?: T
  ): T | undefined => {
    if (!gamle) return nye;
    if (!nye) return gamle;
    const resultat = { ...gamle } as Record<string, unknown>;
    for (const [felt, nyV] of Object.entries(nye) as Array<
      [string, { vaerdi: unknown; sikkerhed: number } | undefined]
    >) {
      if (nyV && nyV.vaerdi !== null && nyV.vaerdi !== undefined && nyV.vaerdi !== '') {
        resultat[felt] = nyV;
      }
    }
    return resultat as T;
  };

  return {
    klassifikation: nyt.klassifikation,
    besked: nyt.besked || eksisterende.besked,
    ...((nyt.bilagBehov ?? eksisterende.bilagBehov)
      ? { bilagBehov: nyt.bilagBehov ?? eksisterende.bilagBehov }
      : {}),
    job: fletGruppe(eksisterende.job, nyt.job),
    fradrag: fletGruppe(eksisterende.fradrag, nyt.fradrag),
    investering: fletGruppe(eksisterende.investering, nyt.investering),
  };
}

/**
 * Beriger et forslag til et honorarjob med automatisk beregnet afstand tur/retur,
 * hvis transportmiddel er sat og bopæl/destination er kendt.
 */
export async function enrichForslagMedAfstand(
  forslag: PosteringForslag,
  beregningKontekst: unknown
): Promise<PosteringForslag> {
  if (forslag.klassifikation !== 'JOB' || !forslag.job) {
    return forslag;
  }

  const transport = forslag.job.transportmiddel?.vaerdi;
  if (!transport || transport === 'NONE') {
    return forslag;
  }

  const bopael =
    (beregningKontekst as Record<string, unknown>)?.hjemmeadresse ||
    (beregningKontekst as Record<string, unknown>)?.bopaelsadresse;
  const destination = forslag.job.destinationAdresse?.vaerdi;

  if (!bopael || typeof bopael !== 'string' || !destination || typeof destination !== 'string') {
    return forslag;
  }

  const nuvaerendeKm = Number(forslag.job.antalKm?.vaerdi);
  if (!nuvaerendeKm || nuvaerendeKm <= 0) {
    try {
      const { beregnRuteDetaljer } = await import('../integrations/openrouteservice');
      const rute = await beregnRuteDetaljer(bopael, destination, { turRetur: true });
      if (rute.km > 0) {
        forslag.job.antalKm = { vaerdi: rute.km, sikkerhed: 0.95 };
        if (rute.fundetAdresse) {
          forslag.job.destinationAdresse = { vaerdi: rute.fundetAdresse, sikkerhed: 0.9 };
        }
        if (!forslag.job.antalTure?.vaerdi) {
          forslag.job.antalTure = { vaerdi: 1, sikkerhed: 0.9 };
        }
      }
    } catch {
      // Ignorer fejl så chat-svar aldrig blokeres
    }
  }

  return forslag;
}
