import { AddressInfo } from "net";
import { creerApp } from "../app";
import { ouvrirBdd } from "../bdd";
import { MotIndisponible, MotsDuJour, SourceMot } from "../motsDuJour";
import { Limits } from "../rateLimit";

// 5 octobre 2026, 12h00 à Bruxelles (UTC+2)
export const MIDI_5_OCTOBRE = Date.UTC(2026, 9, 5, 10, 0, 0);

export const MOTS_PAR_DATE: { [date: string]: string } = {
  "2026-10-01": "CUISINES",
  "2026-10-02": "CHAPEAUX",
  "2026-10-03": "CAMPAGNE",
  "2026-10-04": "RANGEMENT",
  "2026-10-05": "CHATEAUX",
  "2026-10-06": "CLAVIERS",
};

export const DICTIONNAIRE = ["CHATEAUX", "CHAPEAUX", "CAMPAGNE", "CUISINES", "CLAVIERS", "CONCERTS", "RANGEMENT", "RACONTERA"];

export interface Reponse {
  statut: number;
  corps: any;
}

export class Client {
  private cookie: string | undefined;

  // entetesFixes: headers sent with every request (e.g. a simulated client IP)
  public constructor(private readonly url: string, private readonly entetesFixes: { [nom: string]: string } = {}) {}

  public async requete(methode: string, chemin: string, corps?: unknown, entetes: { [nom: string]: string } = {}): Promise<Reponse> {
    const reponse = await fetch(this.url + chemin, {
      method: methode,
      headers: {
        ...(corps !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...this.entetesFixes,
        ...entetes,
      },
      body: corps !== undefined ? JSON.stringify(corps) : undefined,
    });
    const setCookie = reponse.headers.get("set-cookie");
    if (setCookie) {
      const [paire] = setCookie.split(";");
      this.cookie = paire.endsWith("=") ? undefined : paire;
    }
    const texte = await reponse.text();
    let json: unknown = texte;
    try {
      json = JSON.parse(texte);
    } catch {
      // réponse non JSON (fichier statique, 404 vide…)
    }
    return { statut: reponse.status, corps: json };
  }

  public get(chemin: string) {
    return this.requete("GET", chemin);
  }

  public post(chemin: string, corps: unknown = {}) {
    return this.requete("POST", chemin, corps);
  }

  public async inscrire(pseudo: string, motDePasse = "motdepasse-test") {
    const reponse = await this.post("/api/comptes", { pseudo, motDePasse });
    if (reponse.statut !== 201) throw new Error(`Inscription impossible : ${JSON.stringify(reponse.corps)}`);
    return reponse.corps.joueur as { id: number; pseudo: string; couleur: string };
  }
}

export interface Environnement {
  url: string;
  maintenant: number;
  appelsSource: Array<string>;
  client(entetes?: { [nom: string]: string }): Client;
  avancer(millisecondes: number): void;
  fermer(): Promise<void>;
}

// Limits are off by default so the other tests can create as many accounts as they need
const SANS_LIMITES: Limits = {
  failedLoginsPerIp: 1e9,
  failedLoginsPerPseudo: 1e9,
  signUpsPerIp: 1e9,
  passwordChecksPerMinute: 1e9,
  apiRequestsPerIpPerMinute: 1e9,
};

export interface Options {
  limites?: Partial<Limits>;
  inscriptionSurInvitation?: boolean;
  enteteIpClient?: string;
  motsEntrainement?: Array<string>;
}

export async function demarrer(options: Options = {}): Promise<Environnement> {
  const bdd = ouvrirBdd(":memory:");
  const appelsSource: Array<string> = [];
  const source: SourceMot = {
    nom: "test",
    recuperer: async (date: string) => {
      appelsSource.push(date);
      if (!MOTS_PAR_DATE[date]) throw new MotIndisponible(`pas de mot pour ${date}`);
      return MOTS_PAR_DATE[date];
    },
  };

  const env = { maintenant: MIDI_5_OCTOBRE } as Environnement;
  const horloge = () => env.maintenant;
  // Words are stored before the site starts, like the server's sync and import do; visitors never fetch any
  const motsDuJour = new MotsDuJour(bdd, source, horloge);
  const dates = Object.keys(MOTS_PAR_DATE).sort();
  await motsDuJour.importer(dates[0], dates[dates.length - 1], 0, async () => undefined);
  appelsSource.length = 0;

  const app = creerApp({
    bdd,
    motsDuJour,
    dictionnaire: new Set(DICTIONNAIRE),
    horloge,
    fuseau: "Europe/Brussels",
    cookieSecurise: false,
    limites: { ...SANS_LIMITES, ...options.limites },
    inscriptionSurInvitation: options.inscriptionSurInvitation ?? false,
    enteteIpClient: options.enteteIpClient,
    motsEntrainement: options.motsEntrainement ? new Set(options.motsEntrainement) : undefined,
  });

  const serveur = app.listen(0);
  await new Promise((resolve) => serveur.once("listening", resolve));
  const url = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;

  env.url = url;
  env.appelsSource = appelsSource;
  env.client = (entetes) => new Client(url, entetes);
  env.avancer = (millisecondes: number) => {
    env.maintenant += millisecondes;
  };
  env.fermer = async () => {
    await new Promise((resolve) => serveur.close(resolve));
    bdd.close();
  };
  return env;
}
