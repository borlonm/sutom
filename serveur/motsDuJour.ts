import InstanceConfiguration from "../ts/instanceConfiguration";
import { Bdd } from "./bdd";
import { PREMIERE_GRILLE } from "./dates";
import { nettoyerMot } from "./mots";

export class MotIndisponible extends Error {}

// Limits on what a visitor can make the server fetch from sutom.nocle.fr
export const DELAI_TELECHARGEMENT_MS = 5000;
export const DUREE_ECHEC_MS = 5 * 60 * 1000;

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

// Le mot est récupéré une seule fois par date puis gardé en base : il ne quitte jamais le serveur.
export class MotsDuJour {
  // A failed date is not fetched again before this time, so a bot cannot make the server hammer the official site
  private readonly echecs = new Map<string, number>();
  // Concurrent requests for the same date share a single fetch
  private readonly enCours = new Map<string, Promise<string>>();

  public constructor(private readonly bdd: Bdd, private readonly source: SourceMot, private readonly horloge: () => number) {}

  public async getMot(date: string): Promise<string> {
    const existant = this.lire(date);
    if (existant) return existant;
    if (date < PREMIERE_GRILLE) throw new MotIndisponible(`Pas de grille le ${date}`);

    const finEchec = this.echecs.get(date);
    if (finEchec !== undefined && finEchec > this.horloge()) throw new MotIndisponible(`Mot du ${date} indisponible (échec récent)`);

    let recuperation = this.enCours.get(date);
    if (!recuperation) {
      recuperation = this.recupererEtEnregistrer(date).then(
        (mot) => {
          this.echecs.delete(date);
          return mot;
        },
        (erreur) => {
          this.echecs.set(date, this.horloge() + DUREE_ECHEC_MS);
          throw erreur;
        }
      );
      this.enCours.set(date, recuperation);
      recuperation.then(
        () => this.enCours.delete(date),
        () => this.enCours.delete(date)
      );
    }
    return recuperation;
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
