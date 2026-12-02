import InstanceConfiguration from "../ts/instanceConfiguration";
import { Bdd } from "./bdd";
import { decalerDate, PREMIERE_GRILLE } from "./dates";
import { nettoyerMot } from "./mots";

export class MotIndisponible extends Error {}

export const DELAI_TELECHARGEMENT_MS = 5000;
// Pause between two words during a manual import, to stay gentle with the official site
export const PAUSE_IMPORT_MS = 1000;

export interface SourceMot {
  readonly nom: string;
  recuperer(date: string): Promise<string>;
}

// Mot officiel de sutom.nocle.fr (accord de Jonathan, l'auteur de SUTOM).
// Le site officiel charge mots/<Base64("<idPartie>-AAAA-MM-JJ")>.txt (voir ts/dictionnaire.ts).
export class SourceOfficielle implements SourceMot {
  public readonly nom = "officiel";

  public constructor(
    private readonly telecharger: (url: string) => Promise<{ ok: boolean; text(): Promise<string> }> = (url) =>
      fetch(url, { signal: AbortSignal.timeout(DELAI_TELECHARGEMENT_MS) }),
    private readonly adresse: string = "https://sutom.nocle.fr"
  ) {}

  public async recuperer(date: string): Promise<string> {
    const nomFichier = Buffer.from(InstanceConfiguration.idPartieParDefaut + "-" + date, "utf-8").toString("base64");
    let reponse;
    try {
      reponse = await this.telecharger(`${this.adresse}/mots/${nomFichier}.txt`);
    } catch (erreur) {
      throw new MotIndisponible(`Site officiel injoignable (${(erreur as Error).message})`);
    }
    if (!reponse.ok) throw new MotIndisponible(`Mot du ${date} absent du site officiel`);
    return nettoyerMot(await reponse.text());
  }
}

// Pour le développement local : un mot tiré au hasard dans le dictionnaire
export class SourceLocale implements SourceMot {
  public readonly nom = "locale";

  public constructor(private readonly dictionnaire: Array<string>, private readonly aleatoire: () => number = Math.random) {}

  public async recuperer(): Promise<string> {
    return this.dictionnaire[Math.floor(this.aleatoire() * this.dictionnaire.length)];
  }
}

export interface BilanRecuperation {
  recuperes: Array<string>;
  dejaPresents: Array<string>;
  echecs: Array<{ date: string; raison: string }>;
}

// Words are kept in the database and never leave the server.
// Only the server itself fetches them from the official site: synchroniser() on a timer, importer() by hand.
// A visitor's request only reads the database, so nothing a visitor or a bot does can cause a request to sutom.nocle.fr.
export class MotsDuJour {
  private synchronisationEnCours = false;

  public constructor(private readonly bdd: Bdd, private readonly source: SourceMot, private readonly horloge: () => number) {}

  // For visitor requests: database only
  public async getMot(date: string): Promise<string> {
    const mot = this.lire(date);
    if (!mot) throw new MotIndisponible(`Pas de mot enregistré pour le ${date}`);
    return mot;
  }

  // Timer (startup, then every few minutes): stores yesterday's, today's and tomorrow's word if missing.
  // The official site publishes tomorrow's word the day before, so it is usually stored before midnight.
  public async synchroniser(aujourdhui: string): Promise<BilanRecuperation> {
    const bilan: BilanRecuperation = { recuperes: [], dejaPresents: [], echecs: [] };
    if (this.synchronisationEnCours) return bilan;
    this.synchronisationEnCours = true;
    try {
      for (const date of [decalerDate(aujourdhui, -1), aujourdhui, decalerDate(aujourdhui, 1)]) {
        await this.recupererSiAbsent(date, bilan);
      }
    } finally {
      this.synchronisationEnCours = false;
    }
    return bilan;
  }

  // Manual import of past words (serveur/importWords.ts), one word per pause
  public async importer(
    debut: string,
    fin: string,
    pauseMs = PAUSE_IMPORT_MS,
    attendre: (ms: number) => Promise<void> = (ms) => new Promise((resoudre) => setTimeout(resoudre, ms))
  ): Promise<BilanRecuperation> {
    const bilan: BilanRecuperation = { recuperes: [], dejaPresents: [], echecs: [] };
    let premier = true;
    for (let date = debut < PREMIERE_GRILLE ? PREMIERE_GRILLE : debut; date <= fin; date = decalerDate(date, 1)) {
      if (this.lire(date)) {
        bilan.dejaPresents.push(date);
        continue;
      }
      if (!premier) await attendre(pauseMs);
      premier = false;
      await this.recupererSiAbsent(date, bilan);
    }
    return bilan;
  }

  private async recupererSiAbsent(date: string, bilan: BilanRecuperation): Promise<void> {
    if (date < PREMIERE_GRILLE) return;
    if (this.lire(date)) {
      bilan.dejaPresents.push(date);
      return;
    }
    try {
      await this.recupererEtEnregistrer(date);
      bilan.recuperes.push(date);
    } catch (erreur) {
      bilan.echecs.push({ date, raison: erreur instanceof Error ? erreur.message : String(erreur) });
    }
  }

  private async recupererEtEnregistrer(date: string): Promise<string> {
    const mot = await this.source.recuperer(date);
    if (!/^[A-Z]{6,10}$/.test(mot)) throw new MotIndisponible(`Mot du ${date} invalide`);

    this.bdd
      .prepare("INSERT OR IGNORE INTO mots_du_jour (date, mot, source, recupere_le) VALUES (?, ?, ?, ?)")
      .run(date, mot, this.source.nom, this.horloge());
    return this.lire(date) as string;
  }

  public lire(date: string): string | undefined {
    const ligne = this.bdd.prepare("SELECT mot FROM mots_du_jour WHERE date = ?").get(date) as { mot: string } | undefined;
    return ligne?.mot;
  }
}
