import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  Bilag,
  BrugerProfil,
  Fradrag,
  IndkomstAar,
  Investering,
  Job,
  PosteringForslag,
  TransportMiddel,
} from '../types';
import { SIKKERHEDSTAERSKEL } from '../types';
import { dato, kr, talFraFelt } from '../lib/format';
import {
  byggFradragFraKladde,
  byggInvesteringFraKladde,
  byggJobFraKladde,
  findIndkomstAarTilKladde,
  kanGemmeKladde,
  kladdeFraUdtraek,
  kladdeTal,
  usikkertFelt,
  type KladdeFlag,
  type KladdeTekst,
} from '../lib/posteringKladde';
import { Advarsel, Afkrydsning, BeloebFelt, Datofelt, Felt, Knap, Tekstfelt, Vaelger } from './ui';
import { AdresseInput } from './AdresseInput';
import { api, filTilBase64 } from '../lib/api';
import { Paperclip, X } from 'lucide-react';

interface Props {
  forslag: PosteringForslag;
  indkomstAarId: string;
  indkomstAarListe: IndkomstAar[];
  profil?: BrugerProfil;
  /** Alle jobs, så en udgift kan knyttes til det job, den hører til. */
  jobs?: Job[];
  /** Det job, der senest blev oprettet eller brugt i samtalen. Forvalgt til næste udgift. */
  foreslaaetJobId?: string;
  onGemJob: (job: Job) => Promise<unknown>;
  onGemFradrag: (fradrag: Fradrag) => Promise<unknown>;
  onGemInvestering: (inv: Investering) => Promise<unknown>;
  /** Et bilag er lagt op fra kortet, så resten af appen kender det med det samme. */
  onNytBilag?: (bilag: Bilag) => void;
  /** Kaldes efter en vellykket gemning med info om posten, så chatten kan kvittere og give genvej. */
  onGemt: (info?: {
    klassifikation: PosteringForslag['klassifikation'];
    titel: string;
    /** Id på den oprettede post. */
    id: string;
    /** Det job, en udgift blev knyttet til. */
    jobId?: string;
  }) => void;
  onForkast: () => void;
  /**
   * Øges af chatten, når modellen tolker brugerens seneste besked som en
   * utvetydig bekræftelse af dette kort ("ja", "godkend"). Kortet reagerer
   * ved at gemme det, der faktisk står i felterne lige nu — ikke nødvendigvis
   * det oprindelige AI-forslag, hvis brugeren selv har rettet noget.
   */
  bekraeftSignal: number;
}

/** Kortet siger tydeligt, hvad AI'en har forstået: et job, en udgift eller en investering. */
const RUBRIK_LABEL: Record<PosteringForslag['klassifikation'], string> = {
  JOB: 'Job · honorar',
  FRADRAG: 'Udgift · fradrag, rubrik 29',
  INVESTERING: 'Investering · arkiv',
};

const jobNavn = (job: Job) =>
  job.hvervgiver?.trim() || job.booker?.trim() || `Job ${dato(job.startDato)}`;

const sik = (
  gruppe: Record<string, { sikkerhed?: number }> | undefined,
  navn: string
): number | undefined => gruppe?.[navn]?.sikkerhed;

function UsikkerMærke({ sikkerhed }: { sikkerhed: number | undefined }) {
  if (!usikkertFelt(sikkerhed, SIKKERHEDSTAERSKEL)) return null;
  return <span className="ml-1.5 text-2xs font-normal text-negative">usikker, kontrollér</span>;
}

/**
 * Kladdekortet, chatten viser inline, når den foreslår en postering.
 *
 * Genbruger nøjagtig den samme byggelogik som bilagsscanneren
 * (src/lib/posteringKladde.ts), så en rettelse i den logik gælder begge
 * steder. Kortet er selv autoritativt for hvad der bliver gemt — hverken en
 * tekstbekræftelse eller et klik gemmer noget, der ikke står i kortets egne
 * felter i det øjeblik der klikkes.
 */
export function PosteringForslagKort({
  forslag,
  indkomstAarId,
  indkomstAarListe,
  profil,
  jobs = [],
  foreslaaetJobId,
  onGemJob,
  onGemFradrag,
  onGemInvestering,
  onNytBilag,
  onGemt,
  onForkast,
  bekraeftSignal,
}: Props) {
  const forberedt = useMemo(
    () =>
      kladdeFraUdtraek({
        job: forslag.job as never,
        fradrag: forslag.fradrag as never,
        investering: forslag.investering as never,
      }),
    [forslag]
  );

  const [tekst, setTekst] = useState<KladdeTekst>(forberedt.tekst);
  const [flag, setFlag] = useState<KladdeFlag>(forberedt.flag);
  const [valgtIndkomstAarId, setValgtIndkomstAarId] = useState(() =>
    findIndkomstAarTilKladde(
      forslag.klassifikation,
      forberedt.tekst,
      indkomstAarListe,
      indkomstAarId
    )
  );
  const valgtIndkomstAar = useMemo(
    () => indkomstAarListe.find((a) => a.id === valgtIndkomstAarId),
    [indkomstAarListe, valgtIndkomstAarId]
  );
  const [turRetur, setTurRetur] = useState(
    flag.turRetur !== undefined ? flag.turRetur : true
  );
  const [mellemstationer, setMellemstationer] = useState<string[]>(() =>
    tekst.mellemstationer
      ? tekst.mellemstationer.split(';').map((s) => s.trim()).filter(Boolean)
      : []
  );
  const [beregnerAfstand, setBeregnerAfstand] = useState(false);
  const [afstandFejl, setAfstandFejl] = useState<string | null>(null);
  const [afstandBesked, setAfstandBesked] = useState<string | null>(null);
  const [gemmer, setGemmer] = useState(false);
  const [fejl, setFejl] = useState<string | null>(null);
  // En udgift knyttes til et job: det senest brugte i samtalen, ellers det eneste
  // job på samme dato. Ellers står der "ingen", og brugeren vælger selv.
  const [jobId, setJobId] = useState<string>(() => {
    const iAaret = jobs.filter((j) => j.indkomstAarId === valgtIndkomstAarId);
    if (foreslaaetJobId && iAaret.some((j) => j.id === foreslaaetJobId)) return foreslaaetJobId;
    const sammeDag = iAaret.filter((j) => j.startDato === forberedt.tekst.fakturaDato);
    return sammeDag.length === 1 ? sammeDag[0]!.id : '';
  });
  const jobValgmuligheder = useMemo(
    () =>
      jobs
        .filter((j) => j.indkomstAarId === valgtIndkomstAarId)
        .sort((a, b) => b.startDato.localeCompare(a.startDato)),
    [jobs, valgtIndkomstAarId]
  );
  // Skifter brugeren indkomstår, kan det valgte job høre til et andet år.
  const gyldigtJobId = jobValgmuligheder.some((j) => j.id === jobId) ? jobId : '';
  const [bilagListe, setBilagListe] = useState<Bilag[]>([]);
  const [uploaderBilag, setUploaderBilag] = useState(false);
  const [bilagFejl, setBilagFejl] = useState<string | null>(null);
  const [traekkerOver, setTraekkerOver] = useState(false);
  const sidsteBeregningRef = useRef<{ enkeltTurKm: number; turReturKm: number } | null>(null);

  const beregnAfstand = async (overstyrTurRetur?: boolean) => {
    if (!tekst.destinationAdresse?.trim()) return;
    const aktivTurRetur = overstyrTurRetur !== undefined ? overstyrTurRetur : turRetur;
    setAfstandFejl(null);
    setAfstandBesked(null);
    setBeregnerAfstand(true);
    try {
      const stops = mellemstationer.map((s) => s.trim()).filter(Boolean);
      const bopael =
        profil?.hjemmeadresse?.trim() || valgtIndkomstAar?.hjemmeadresse?.trim() || '';
      const res = await api.beregnAfstand(
        bopael,
        tekst.destinationAdresse,
        {
          mellemstationer: stops,
          turRetur: aktivTurRetur,
        }
      );
      setTekst((prev) => ({
        ...prev,
        antalKm: String(res.km),
        destinationAdresse: res.fundetAdresse || prev.destinationAdresse || '',
      }));
      sidsteBeregningRef.current = {
        enkeltTurKm: res.enkeltTurKm ?? (aktivTurRetur ? Math.round((res.km / 2) * 10) / 10 : res.km),
        turReturKm: aktivTurRetur ? res.km : Math.round((res.enkeltTurKm ?? res.km) * 2 * 10) / 10,
      };
      const stopInfo =
        stops.length > 0
          ? ` (via ${stops.length} mellemstation${stops.length > 1 ? 'er' : ''})`
          : '';
      const besked = aktivTurRetur
        ? `Beregnet: ${res.km} km tur/retur${res.enkeltTurKm ? ` (${res.enkeltTurKm} km hver vej)` : ''}${stopInfo}`
        : `Beregnet: ${res.km} km enkelt tur${stopInfo}`;
      setAfstandBesked(besked);
    } catch (err) {
      setAfstandFejl(err instanceof Error ? err.message : 'Afstanden kunne ikke beregnes.');
    } finally {
      setBeregnerAfstand(false);
    }
  };

  const skiftTurRetur = (nyTurRetur: boolean) => {
    setTurRetur(nyTurRetur);
    setFlag((prev) => ({ ...prev, turRetur: nyTurRetur }));

    const nuvaerendeKm = talFraFelt(tekst.antalKm || '');

    if (nuvaerendeKm > 0) {
      let nytKm: number;
      if (
        sidsteBeregningRef.current &&
        (nuvaerendeKm === sidsteBeregningRef.current.turReturKm ||
          nuvaerendeKm === sidsteBeregningRef.current.enkeltTurKm)
      ) {
        nytKm = nyTurRetur
          ? sidsteBeregningRef.current.turReturKm
          : sidsteBeregningRef.current.enkeltTurKm;
      } else {
        nytKm = nyTurRetur
          ? Math.round(nuvaerendeKm * 2 * 10) / 10
          : Math.round((nuvaerendeKm / 2) * 10) / 10;
      }

      setTekst((prev) => ({ ...prev, antalKm: String(nytKm) }));

      if (afstandBesked) {
        const enkelt = nyTurRetur ? Math.round((nytKm / 2) * 10) / 10 : nytKm;
        const stops = mellemstationer.map((s) => s.trim()).filter(Boolean);
        const stopsTxt =
          stops.length > 0
            ? ` (via ${stops.length} mellemstation${stops.length > 1 ? 'er' : ''})`
            : '';
        setAfstandBesked(
          nyTurRetur
            ? `Beregnet: ${nytKm} km tur/retur (${enkelt} km hver vej)${stopsTxt}`
            : `Beregnet: ${nytKm} km enkelt tur${stopsTxt}`
        );
      }
    } else if (tekst.destinationAdresse?.trim()) {
      void beregnAfstand(nyTurRetur);
    }
  };

  const laegBilagOp = async (filer: FileList | File[]) => {
    const valgte = Array.from(filer);
    if (valgte.length === 0) return;
    setBilagFejl(null);
    setUploaderBilag(true);
    try {
      for (const fil of valgte) {
        const svar = await api.uploadBilag({
          data: await filTilBase64(fil),
          mimeType: fil.type || 'application/pdf',
          filnavn: fil.name,
        });
        onNytBilag?.(svar.bilag);
        // En dublet er den samme fil, som allerede ligger i arkivet. Den
        // knyttes til posten i stedet for at blive afvist.
        setBilagListe((b) => (b.some((x) => x.id === svar.bilag.id) ? b : [...b, svar.bilag]));
      }
    } catch (err) {
      setBilagFejl(err instanceof Error ? err.message : 'Filen kunne ikke lægges op.');
    } finally {
      setUploaderBilag(false);
    }
  };

  const bilagIds = bilagListe.map((b) => b.id);

  const standardBooker = (profil?.fastBooker ?? profil?.fastHvervgiver ?? '').trim();
  const erStandardBooker =
    standardBooker !== '' &&
    (tekst.booker ?? '').trim().toLowerCase() === standardBooker.toLowerCase();

  const kanGemme =
    kanGemmeKladde(forslag.klassifikation, tekst) && !valgtIndkomstAar?.laast;

  // Første render tæller ikke som en bekræftelse — kun en ændring i signalet,
  // efter kortet allerede er vist, betyder at chatten har set en bekræftelse.
  const forrigeSignal = useRef(bekraeftSignal);
  useEffect(() => {
    if (bekraeftSignal !== forrigeSignal.current) {
      forrigeSignal.current = bekraeftSignal;
      if (kanGemme) void godkend();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bekraeftSignal]);

  const godkend = async () => {
    setGemmer(true);
    setFejl(null);
    try {
      let gemtTitel = forslag.besked;
      let gemtId: string;
      let gemtJobId: string | undefined;
      if (forslag.klassifikation === 'JOB') {
        const nyt = byggJobFraKladde(tekst, flag, valgtIndkomstAarId, bilagIds);
        gemtTitel = nyt.hvervgiver || nyt.booker || gemtTitel;
        gemtId = `job-${Date.now()}`;
        await onGemJob({ id: gemtId, ...nyt });
      } else if (forslag.klassifikation === 'FRADRAG') {
        const nyt = byggFradragFraKladde(tekst, valgtIndkomstAarId, bilagIds);
        gemtTitel = nyt.beskrivelse || gemtTitel;
        gemtId = `fradrag-${Date.now()}`;
        gemtJobId = gyldigtJobId || undefined;
        await onGemFradrag({ id: gemtId, ...nyt, jobId: gemtJobId });
      } else {
        const nyt = byggInvesteringFraKladde(tekst, valgtIndkomstAarId, bilagIds);
        gemtTitel = nyt.titel || gemtTitel;
        gemtId = `inv-${Date.now()}`;
        await onGemInvestering({ id: gemtId, ...nyt });
      }
      onGemt({
        klassifikation: forslag.klassifikation,
        titel: gemtTitel,
        id: gemtId,
        jobId: gemtJobId,
      });
    } catch (err) {
      setFejl(err instanceof Error ? err.message : 'Posten kunne ikke gemmes.');
    } finally {
      setGemmer(false);
    }
  };

  return (
    <div className="mt-2 max-w-[68ch] border border-rule-strong bg-surface p-4">
      <div className="mb-3 flex items-center justify-between">
        <span className="text-2xs font-medium uppercase tracking-wide text-ink-faint">
          {RUBRIK_LABEL[forslag.klassifikation]}
        </span>
        <button
          type="button"
          onClick={onForkast}
          className="text-2xs text-ink-faint underline underline-offset-4 hover:text-ink"
        >
          Forkast
        </button>
      </div>

      <Felt
        label="Indkomstår"
        hjaelp="Valgt automatisk ud fra datoen; kontrollér før du gemmer."
        paakraevet
      >
        {(id) => (
          <Vaelger
            id={id}
            value={valgtIndkomstAarId}
            onChange={(e) => setValgtIndkomstAarId(e.target.value)}
          >
            {[...indkomstAarListe]
              .sort((a, b) => b.aar - a.aar)
              .map((aar) => (
                <option key={aar.id} value={aar.id} disabled={aar.laast}>
                  {aar.aar}{aar.laast ? ' (låst)' : ''}
                </option>
              ))}
          </Vaelger>
        )}
      </Felt>

      {valgtIndkomstAar?.laast && (
        <Advarsel art="neutral" titel={`Indkomståret ${valgtIndkomstAar.aar} er låst`}>
          Lås året op under Indkomstår, før posten kan oprettes.
        </Advarsel>
      )}

      {forslag.klassifikation === 'JOB' && (
        <div className="mt-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Felt label="Hvervgiver">
              {(id) => (
                <>
                  <Tekstfelt
                    id={id}
                    value={tekst.hvervgiver ?? ''}
                    onChange={(e) => setTekst({ ...tekst, hvervgiver: e.target.value })}
                  />
                  <UsikkerMærke sikkerhed={sik(forslag.job as never, 'hvervgiver')} />
                </>
              )}
            </Felt>
            <Felt label="Booker">
              {(id) => (
                <>
                  <Tekstfelt
                    id={id}
                    value={tekst.booker ?? ''}
                    onChange={(e) => setTekst({ ...tekst, booker: e.target.value })}
                  />
                  <UsikkerMærke sikkerhed={sik(forslag.job as never, 'booker')} />
                  {erStandardBooker && (
                    <span className="mt-1 flex items-center gap-2 text-2xs text-ink-faint">
                      Standard fra din profil
                      <button
                        type="button"
                        onClick={() => setTekst({ ...tekst, booker: '' })}
                        className="underline underline-offset-4 hover:text-ink"
                      >
                        Fjern
                      </button>
                    </span>
                  )}
                </>
              )}
            </Felt>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Felt label="Honorar" paakraevet>
              {(id) => (
                <>
                  <BeloebFelt
                    id={id}
                    vaerdi={tekst.honorar ?? ''}
                    onVaerdi={(v) => setTekst({ ...tekst, honorar: v })}
                  />
                  <UsikkerMærke sikkerhed={sik(forslag.job as never, 'honorar')} />
                </>
              )}
            </Felt>
            <Felt label="Betalt skat for jobbet">
              {(id) => (
                <>
                  <BeloebFelt
                    id={id}
                    vaerdi={tekst.betaltSkat ?? ''}
                    onVaerdi={(v) => setTekst({ ...tekst, betaltSkat: v })}
                  />
                  <UsikkerMærke sikkerhed={sik(forslag.job as never, 'betaltSkat')} />
                </>
              )}
            </Felt>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Felt label="Startdato" paakraevet>
              {(id) => (
                <Datofelt
                  id={id}
                  value={tekst.startDato ?? ''}
                  onChange={(e) => setTekst({ ...tekst, startDato: e.target.value })}
                />
              )}
            </Felt>
            <Felt label="Betalingsdato">
              {(id) => (
                <Datofelt
                  id={id}
                  value={tekst.betalingsDato ?? ''}
                  onChange={(e) => setTekst({ ...tekst, betalingsDato: e.target.value })}
                />
              )}
            </Felt>
            <Felt label="Transportmiddel">
              {(id) => (
                <Vaelger
                  id={id}
                  value={tekst.transportmiddel || 'NONE'}
                  onChange={(e) =>
                    setTekst({ ...tekst, transportmiddel: e.target.value as TransportMiddel })
                  }
                >
                  <option value="NONE">Ingen kørsel</option>
                  <option value="OWN_CAR_MC">Egen bil, rubrik 29</option>
                  <option value="OWN_BIKE">Egen cykel, rubrik 29</option>
                  <option value="PASSENGER">Passager, rubrik 51</option>
                </Vaelger>
              )}
            </Felt>
          </div>
          {tekst.transportmiddel && tekst.transportmiddel !== 'NONE' && (
            <div className="space-y-3 border-t border-rule pt-3">
              <Felt
                label="Destination / arbejdssted"
                hjaelp={
                  !valgtIndkomstAar?.hjemmeadresse
                    ? 'Sæt en hjemmeadresse på indkomståret for at kunne beregne afstanden automatisk.'
                    : undefined
                }
              >
                {(id) => (
                  <div className="flex gap-2">
                    <div className="flex-1">
                      <AdresseInput
                        id={id}
                        value={tekst.destinationAdresse ?? ''}
                        placeholder="Spillested, øvelokale eller adresse"
                        onChange={(v) => setTekst({ ...tekst, destinationAdresse: v })}
                      />
                    </div>
                    <Knap
                      onClick={() => beregnAfstand()}
                      disabled={
                        beregnerAfstand ||
                        !(profil?.hjemmeadresse?.trim() || valgtIndkomstAar?.hjemmeadresse?.trim()) ||
                        !tekst.destinationAdresse?.trim()
                      }
                      title="Beregner køreafstand via DAWA/OSRM ud fra bopæl og destination."
                    >
                      {beregnerAfstand ? 'Beregner…' : 'Beregn km'}
                    </Knap>
                  </div>
                )}
              </Felt>

              {mellemstationer.length > 0 && (
                <div className="space-y-2 border-l-2 border-rule-strong pl-3">
                  <span className="text-2xs font-medium text-ink-muted">
                    Mellemstationer undervejs:
                  </span>
                  {mellemstationer.map((stop, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <div className="flex-1">
                        <AdresseInput
                          value={stop}
                          placeholder={`Mellemstation ${idx + 1} (f.eks. øvelokale eller opsamling)`}
                          onChange={(v) => {
                            const kopi = [...mellemstationer];
                            kopi[idx] = v;
                            setMellemstationer(kopi);
                            setTekst({ ...tekst, mellemstationer: kopi.join('; ') });
                          }}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const kopi = mellemstationer.filter((_, i) => i !== idx);
                          setMellemstationer(kopi);
                          setTekst({ ...tekst, mellemstationer: kopi.join('; ') });
                        }}
                        className="text-xs text-ink-faint hover:text-negative"
                        title="Fjern mellemstation"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <Afkrydsning
                  label="Tur/retur (retur til bopæl)"
                  checked={turRetur}
                  onChange={(e) => skiftTurRetur(e.target.checked)}
                />
                <button
                  type="button"
                  onClick={() => {
                    const kopi = [...mellemstationer, ''];
                    setMellemstationer(kopi);
                  }}
                  className="text-2xs text-ink-muted underline underline-offset-4 hover:text-ink"
                >
                  + Tilføj mellemstation
                </button>
              </div>

              {afstandBesked && (
                <p className="text-2xs font-medium text-positive">{afstandBesked}</p>
              )}
              {afstandFejl && (
                <p className="text-2xs text-negative">{afstandFejl}</p>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <Felt
                  label="Kilometer pr. tur"
                  hjaelp={turRetur ? 'Hele turen (tur/retur)' : 'Enkelt tur'}
                >
                  {(id) => (
                    <BeloebFelt
                      id={id}
                      vaerdi={tekst.antalKm ?? ''}
                      onVaerdi={(v) => setTekst({ ...tekst, antalKm: v })}
                      suffiks="km"
                    />
                  )}
                </Felt>
                <Felt label="Antal ture">
                  {(id) => (
                    <BeloebFelt
                      id={id}
                      vaerdi={tekst.antalTure ?? '1'}
                      onVaerdi={(v) => setTekst({ ...tekst, antalTure: v })}
                      suffiks=""
                    />
                  )}
                </Felt>
              </div>
            </div>
          )}
          <Afkrydsning
            label="Fritaget for AM-bidrag"
            checked={Boolean(flag.amBidragFritaget)}
            onChange={(e) => setFlag({ ...flag, amBidragFritaget: e.target.checked })}
          />
          <Afkrydsning
            label="Bestyrelses-, udvalgs- eller kommissionshverv"
            checked={Boolean(flag.erBestyrelseshverv)}
            onChange={(e) => setFlag({ ...flag, erBestyrelseshverv: e.target.checked })}
          />
        </div>
      )}

      {forslag.klassifikation === 'FRADRAG' && (
        <div className="space-y-3">
          <Felt label="Omkostning" paakraevet>
            {(id) => (
              <>
                <Tekstfelt
                  id={id}
                  value={tekst.beskrivelse ?? ''}
                  onChange={(e) => setTekst({ ...tekst, beskrivelse: e.target.value })}
                />
                <UsikkerMærke sikkerhed={sik(forslag.fradrag as never, 'beskrivelse')} />
              </>
            )}
          </Felt>
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
            <Felt label="Fakturadato" paakraevet>
              {(id) => (
                <Datofelt
                  id={id}
                  value={tekst.fakturaDato ?? ''}
                  onChange={(e) => setTekst({ ...tekst, fakturaDato: e.target.value })}
                />
              )}
            </Felt>
            <Felt label="Beløb" paakraevet>
              {(id) => (
                <BeloebFelt
                  id={id}
                  vaerdi={tekst.fakturaBeloeb ?? ''}
                  onVaerdi={(v) => setTekst({ ...tekst, fakturaBeloeb: v })}
                />
              )}
            </Felt>
            <div className="flex flex-col justify-end pb-1">
              <span className="text-2xs text-ink-muted">Fradrag</span>
              <span className="tal text-sm font-semibold text-ink">
                {kr(
                  (kladdeTal(tekst, 'fakturaBeloeb') *
                    (tekst.fradragsProcent === '' ? 100 : kladdeTal(tekst, 'fradragsProcent'))) /
                    100
                )}{' '}
                kr.
              </span>
            </div>
          </div>
          <Felt
            label="Tilknyttet job"
            hjaelp={
              gyldigtJobId
                ? 'Valgt ud fra datoen eller det job, du lige har arbejdet med. Ret, hvis det ikke passer.'
                : 'Vælg jobbet, hvis udgiften gælder netop det, fx parkering eller bro. Ellers står den uden job.'
            }
          >
            {(id) => (
              <Vaelger id={id} value={gyldigtJobId} onChange={(e) => setJobId(e.target.value)}>
                <option value="">Ingen bestemt jobtilknytning</option>
                {jobValgmuligheder.map((job) => (
                  <option key={job.id} value={job.id}>
                    {dato(job.startDato)} · {jobNavn(job)} · {kr(job.honorar)} kr.
                  </option>
                ))}
              </Vaelger>
            )}
          </Felt>
        </div>
      )}

      {forslag.klassifikation === 'INVESTERING' && (
        <div className="space-y-3">
          <Felt label="Investering" paakraevet>
            {(id) => (
              <Tekstfelt
                id={id}
                value={tekst.titel ?? ''}
                onChange={(e) => setTekst({ ...tekst, titel: e.target.value })}
              />
            )}
          </Felt>
          <div className="grid gap-3 sm:grid-cols-2">
            <Felt label="Fakturadato" paakraevet>
              {(id) => (
                <Datofelt
                  id={id}
                  value={tekst.fakturaDato ?? ''}
                  onChange={(e) => setTekst({ ...tekst, fakturaDato: e.target.value })}
                />
              )}
            </Felt>
            <Felt label="Beløb" paakraevet>
              {(id) => (
                <BeloebFelt
                  id={id}
                  vaerdi={tekst.beloeb ?? ''}
                  onVaerdi={(v) => setTekst({ ...tekst, beloeb: v })}
                />
              )}
            </Felt>
          </div>
        </div>
      )}

      {forslag.bilagBehov && (
        <div
          className={`overgang mt-4 border-t border-rule pt-3 ${traekkerOver ? 'bg-sunk' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setTraekkerOver(true);
          }}
          onDragLeave={() => setTraekkerOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setTraekkerOver(false);
            void laegBilagOp(e.dataTransfer.files);
          }}
        >
          <p className="truncate text-2xs font-medium uppercase tracking-wide text-ink-faint">
            Bilag til {forslag.bilagBehov}
          </p>
          <p className="mt-1 text-xs text-ink-muted">
            Har du kvitteringen eller bilaget? Læg det op her.
          </p>

          {bilagListe.length > 0 && (
            <ul className="mt-2 space-y-1">
              {bilagListe.map((b) => (
                <li key={b.id} className="flex items-center gap-2 text-xs text-ink">
                  <Paperclip className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{b.filnavn}</span>
                  <button
                    type="button"
                    onClick={() => setBilagListe((l) => l.filter((x) => x.id !== b.id))}
                    className="text-ink-faint hover:text-negative"
                    aria-label={`Fjern ${b.filnavn} fra posten`}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            <label className="overgang inline-flex cursor-pointer items-center gap-1.5 border border-rule-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-sunk focus-within:ring-2 focus-within:ring-ink">
              <input
                type="file"
                multiple
                accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,application/pdf,image/*"
                className="sr-only"
                disabled={uploaderBilag}
                onChange={(e) => {
                  if (e.target.files) void laegBilagOp(e.target.files);
                  e.target.value = '';
                }}
              />
              <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
              {uploaderBilag ? 'Lægger op…' : bilagListe.length > 0 ? 'Tilføj flere' : 'Vælg bilag'}
            </label>
            <span className="text-2xs text-ink-faint">
              {bilagListe.length === 0
                ? 'Eller træk filen hertil. Har du det ikke, kan du godkende uden.'
                : 'PDF, PNG, JPG, WEBP eller HEIC.'}
            </span>
          </div>

          {bilagFejl && (
            <p role="alert" className="mt-2 text-2xs text-negative">
              {bilagFejl}
            </p>
          )}
        </div>
      )}

      {fejl && <p className="mt-3 text-2xs text-negative">{fejl}</p>}

      <div className="mt-4 flex justify-end gap-2 border-t border-rule pt-3">
        <Knap art="primaer" onClick={godkend} disabled={gemmer || uploaderBilag || !kanGemme}>
          {gemmer ? 'Gemmer' : 'Godkend og opret'}
        </Knap>
      </div>
    </div>
  );
}
