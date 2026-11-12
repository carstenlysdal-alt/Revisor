import { describe, it, expect } from 'vitest';
import {
  rensAnalyse,
  rensPosteringForslag,
  fletForslag,
  opdagBilagBehov,
  bilagBehovForForslag,
  paafoerStandardBooker,
} from './normaliser';
import { BilagsAnalyseSkema, PosteringForslagSkema } from './skema';

describe('rensPosteringForslag', () => {
  it('fjerner markdown og omsluttende anførselstegn fra tekstfelter', () => {
    const raa = PosteringForslagSkema.parse({
      klassifikation: 'JOB',
      besked: '"Opretter et job for **Vega Musikhus**"',
      job: {
        hvervgiver: { vaerdi: '**Vega Musikhus**', sikkerhed: 0.9 },
        type: { vaerdi: '"Koncert"', sikkerhed: 0.6 },
      },
    });

    const rent = rensPosteringForslag(raa);

    expect(rent.besked).toBe('Opretter et job for **Vega Musikhus**');
    expect(rent.job?.hvervgiver.vaerdi).toBe('Vega Musikhus');
    expect(rent.job?.type.vaerdi).toBe('Koncert');
  });

  it('bevarer null-værdier i stedet for at gætte en tom streng ind som noget', () => {
    const raa = PosteringForslagSkema.parse({
      klassifikation: 'FRADRAG',
      besked: 'Et fradrag',
      fradrag: {
        beskrivelse: { vaerdi: 'Parkering', sikkerhed: 0.9 },
        fakturaDato: { vaerdi: null, sikkerhed: 0 },
      },
    });

    const rent = rensPosteringForslag(raa);
    expect(rent.fradrag?.fakturaDato.vaerdi).toBeNull();
  });

  it('lader tal og booleans stå urørt', () => {
    const raa = PosteringForslagSkema.parse({
      klassifikation: 'JOB',
      besked: 'x',
      job: {
        honorar: { vaerdi: 5000, sikkerhed: 0.9 },
        amBidragFritaget: { vaerdi: true, sikkerhed: 0.9 },
      },
    });

    const rent = rensPosteringForslag(raa);
    expect(rent.job?.honorar.vaerdi).toBe(5000);
    expect(rent.job?.amBidragFritaget.vaerdi).toBe(true);
  });
});

describe('fletForslag', () => {
  it('fletter et nyt forslag over et eksisterende, så eksisterende felter ikke overskrives med tomme felter', () => {
    const gammelt = rensPosteringForslag(
      PosteringForslagSkema.parse({
        klassifikation: 'JOB',
        besked: 'Opretter job for Kolding Bibliotek',
        job: {
          hvervgiver: 'Kolding Bibliotek',
          honorar: 2000,
          amBidragFritaget: true,
        },
      })
    );

    const nyt = rensPosteringForslag(
      PosteringForslagSkema.parse({
        klassifikation: 'JOB',
        besked: 'Tilføjede dato og kørsel',
        job: {
          startDato: '2026-09-13',
          transportmiddel: 'OWN_CAR_MC',
        },
      })
    );

    const flettet = fletForslag(gammelt, nyt);

    expect(flettet.job?.hvervgiver.vaerdi).toBe('Kolding Bibliotek');
    expect(flettet.job?.honorar.vaerdi).toBe(2000);
    expect(flettet.job?.amBidragFritaget.vaerdi).toBe(true);
    expect(flettet.job?.startDato.vaerdi).toBe('2026-09-13');
    expect(flettet.job?.transportmiddel.vaerdi).toBe('OWN_CAR_MC');
  });
});

describe('rensAnalyse (regression — uændret af de nye tilføjelser)', () => {
  it('renser stadig et almindeligt bilagsudtræk', () => {
    const raa = BilagsAnalyseSkema.parse({
      klassifikation: 'FRADRAG',
      sikkerhed: 0.9,
      resume: 'En kvittering',
      revisorNotat: '"Fuldt fradrag i rubrik 29."',
      fradrag: { beskrivelse: { vaerdi: '**Parkering**', sikkerhed: 0.9 } },
    });

    const rent = rensAnalyse(raa);
    expect(rent.revisorNotat).toBe('Fuldt fradrag i rubrik 29.');
    expect(rent.fradrag?.beskrivelse.vaerdi).toBe('Parkering');
  });
});

describe('bilagBehov', () => {
  it('læser modellens navn for udgiften og dropper tomme værdier', () => {
    const frokost = PosteringForslagSkema.parse({
      klassifikation: 'JOB',
      besked: 'x',
      bilagBehov: ' "frokost" ',
    });
    expect(rensPosteringForslag(frokost).bilagBehov).toBe('frokost');

    for (const tom of ['', 'null', null, 5]) {
      const intet = PosteringForslagSkema.parse({
        klassifikation: 'JOB',
        besked: 'x',
        bilagBehov: tom,
      });
      expect(rensPosteringForslag(intet)).not.toHaveProperty('bilagBehov');
    }
  });

  it('bevarer markeringen, når en rettelse flettes ind over udkastet', () => {
    const gammelt = rensPosteringForslag(
      PosteringForslagSkema.parse({
        klassifikation: 'FRADRAG',
        besked: 'Frokost',
        bilagBehov: 'frokost',
        fradrag: { beskrivelse: { vaerdi: 'Frokost', sikkerhed: 0.9 } },
      })
    );
    const nyt = rensPosteringForslag(
      PosteringForslagSkema.parse({
        klassifikation: 'FRADRAG',
        besked: 'Beløb rettet',
        fradrag: { fakturaBeloeb: { vaerdi: 85, sikkerhed: 0.9 } },
      })
    );

    expect(fletForslag(gammelt, nyt).bilagBehov).toBe('frokost');
  });
});

describe('opdagBilagBehov', () => {
  it('finder udgifter i brugerens egen besked', () => {
    expect(opdagBilagBehov('Spillede i Aarhus, parkering var 85 kr.')).toBe('parkering');
    expect(opdagBilagBehov('Betalte P-billet ved Vega')).toBe('parkering');
    expect(opdagBilagBehov('Købte frokost til bandet')).toBe('frokost');
    expect(opdagBilagBehov('Jeg har haft et udlæg til gaffa på 120 kr.')).toBe('udlæg');
    expect(opdagBilagBehov('Lagde selv ud for kabler')).toBe('udlæg');
  });

  it('spørger ikke, når der ingen udgift er nævnt', () => {
    expect(opdagBilagBehov('Spillede for Jazzhus, fik 3000 kr., kørte selv derover')).toBeNull();
    expect(opdagBilagBehov('Der var ingen parkering at betale')).toBeNull();
    expect(opdagBilagBehov('Gratis frokost ved spillestedet')).toBeNull();
    expect(opdagBilagBehov('')).toBeNull();
    expect(opdagBilagBehov(undefined)).toBeNull();
  });
});

describe('bilagBehovForForslag', () => {
  const forslag = (raa: object) =>
    rensPosteringForslag(PosteringForslagSkema.parse({ besked: 'x', ...raa }));

  it('spørger altid ved en ren udgift, med udgiftens egen beskrivelse som navn', () => {
    expect(
      bilagBehovForForslag(
        forslag({ klassifikation: 'FRADRAG', fradrag: { beskrivelse: { vaerdi: 'Mikrofonstativ', sikkerhed: 0.9 } } }),
        'Købt et mikrofonstativ'
      )
    ).toBe('Mikrofonstativ');
    expect(bilagBehovForForslag(forslag({ klassifikation: 'FRADRAG' }), '')).toBe('udgiften');
  });

  it('spørger ved et job, kun når en udgift er nævnt', () => {
    const job = forslag({ klassifikation: 'JOB' });
    expect(bilagBehovForForslag(job, 'Spillede på Vega, fik 4000 kr., frokost 90 kr.')).toBe('frokost');
    expect(bilagBehovForForslag(job, 'Spillede på Vega, fik 4000 kr.')).toBeNull();
  });

  it('lader modellens egen markering gå forud', () => {
    expect(
      bilagBehovForForslag(forslag({ klassifikation: 'JOB', bilagBehov: 'taxa' }), 'Spillede på Vega')
    ).toBe('taxa');
  });
});

describe('paafoerStandardBooker', () => {
  const forslag = (raa: object) =>
    rensPosteringForslag(PosteringForslagSkema.parse({ besked: 'x', ...raa }));

  it('sætter den faste booker på et job uden booker', () => {
    const ud = paafoerStandardBooker(
      forslag({ klassifikation: 'JOB', job: { honorar: { vaerdi: 3000, sikkerhed: 0.9 } } }),
      'Danes Drum Company'
    );
    expect(ud.job?.booker?.vaerdi).toBe('Danes Drum Company');
    expect(ud.job?.honorar.vaerdi).toBe(3000);
  });

  it('overskriver ikke en booker, brugeren selv har nævnt', () => {
    const ud = paafoerStandardBooker(
      forslag({ klassifikation: 'JOB', job: { booker: { vaerdi: 'Vega Booking', sikkerhed: 0.9 } } }),
      'Danes Drum Company'
    );
    expect(ud.job?.booker?.vaerdi).toBe('Vega Booking');
  });

  it('rører hverken udgifter eller profiler uden fast booker', () => {
    const udgift = forslag({ klassifikation: 'FRADRAG' });
    expect(paafoerStandardBooker(udgift, 'Danes Drum Company')).toBe(udgift);
    const job = forslag({ klassifikation: 'JOB' });
    expect(paafoerStandardBooker(job, '')).toBe(job);
    expect(paafoerStandardBooker(job, undefined)).toBe(job);
  });
});
