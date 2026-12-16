import Api, { GroupeApi, ResultatsDuJourApi } from "./api";
import { el } from "./dom";
import ResultatsDisplayer from "./resultatsDisplayer";

// A tournament's results day by day (#70): previous / next day, a month calendar, tabs to switch tournament

interface JoursApi {
  mois: string;
  aujourdhui: string;
  premiere: string;
  jours: Array<{ date: string; gagnants: Array<string> }>;
}

interface Tournoi {
  id: number;
  nom: string;
}

function decalerJour(date: string, jours: number): string {
  const [annee, mois, jour] = date.split("-").map(Number);
  return new Date(Date.UTC(annee, mois - 1, jour + jours)).toISOString().slice(0, 10);
}

function decalerMois(mois: string, nombre: number): string {
  const [annee, numero] = mois.split("-").map(Number);
  return new Date(Date.UTC(annee, numero - 1 + nombre, 1)).toISOString().slice(0, 7);
}

function dateLocale(date: string): Date {
  const [annee, mois, jour] = date.split("-").map(Number);
  return new Date(annee, mois - 1, jour);
}

function fleche(texte: string, libelle: string, actif: boolean, action: () => void): HTMLButtonElement {
  const bouton = el("button", { type: "button", class: "bouton-fleche", "aria-label": libelle, disabled: actif ? undefined : "" }, texte);
  bouton.addEventListener("click", action);
  return bouton;
}

export default class ResultatsJours {
  public readonly element: HTMLElement;
  private readonly _onglets = el("div", { class: "onglets" });
  private readonly _navigation = el("div", { class: "jour-navigation" });
  private readonly _calendrier = el("div", { class: "calendrier" });
  private readonly _resultats = el("div", { class: "resultats-zone" });
  private _jours: JoursApi | undefined;
  private _date: string | undefined;
  private _demande = 0;

  public constructor(
    private readonly _tournoi: Tournoi,
    date: string | undefined,
    private readonly _onClicJoueur: (joueurId: number) => void,
    private readonly _onChangerTournoi: (tournoi: Tournoi, date: string | undefined) => void
  ) {
    this._date = date;
    this.element = el("div", { class: "resultats-jours" }, this._onglets, this._navigation, this._calendrier, this._resultats);
    this._resultats.appendChild(el("p", {}, "Chargement…"));
    this.chargerOnglets();
    this.chargerMois(date?.slice(0, 7), true);
  }

  // Several tournaments: one tab each, the day stays the same
  private chargerOnglets(): void {
    Api.requete<{ groupes: Array<GroupeApi> }>("GET", "/groupes").then(
      ({ groupes }) => {
        if (groupes.length < 2) return;
        for (const groupe of groupes) {
          const actif = groupe.id === this._tournoi.id;
          const onglet = el("button", { type: "button", class: actif ? "onglet onglet-actif" : "onglet", "aria-pressed": String(actif) }, groupe.nom);
          if (!actif) onglet.addEventListener("click", () => this._onChangerTournoi({ id: groupe.id, nom: groupe.nom }, this._date));
          this._onglets.appendChild(onglet);
        }
      },
      () => undefined
    );
  }

  private chargerMois(mois: string | undefined, avecResultats: boolean): void {
    Api.requete<JoursApi>("GET", `/groupes/${this._tournoi.id}/jours${mois ? `?mois=${mois}` : ""}`).then(
      (jours) => {
        this._jours = jours;
        if (this._date === undefined || this._date > jours.aujourdhui) this._date = jours.aujourdhui;
        this.dessinerNavigation();
        this.dessinerCalendrier();
        if (avecResultats) this.chargerResultats();
      },
      (raison) => this.afficherMessage(Api.messageErreur(raison))
    );
  }

  private choisir(date: string): void {
    const jours = this._jours;
    if (!jours || date < jours.premiere || date > jours.aujourdhui) return;
    this._date = date;
    if (date.slice(0, 7) !== jours.mois) {
      this.chargerMois(date.slice(0, 7), true);
      return;
    }
    this.dessinerNavigation();
    this.dessinerCalendrier();
    this.chargerResultats();
  }

  private dessinerNavigation(): void {
    const jours = this._jours as JoursApi;
    const date = this._date as string;
    const libelle = dateLocale(date).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    this._navigation.replaceChildren(
      fleche("‹", "Jour précédent", date > jours.premiere, () => this.choisir(decalerJour(date, -1))),
      el("h3", { "aria-live": "polite" }, libelle),
      fleche("›", "Jour suivant", date < jours.aujourdhui, () => this.choisir(decalerJour(date, 1)))
    );
  }

  private dessinerCalendrier(): void {
    const jours = this._jours as JoursApi;
    const [annee, numero] = jours.mois.split("-").map(Number);
    const gagnants = new Map(jours.jours.map((jour) => [jour.date, jour.gagnants]));
    const grille = el("div", { class: "calendrier-grille" }, ...["L", "M", "M", "J", "V", "S", "D"].map((jour) => el("span", { class: "calendrier-semaine", "aria-hidden": "true" }, jour)));

    // Monday first
    const decalage = (new Date(Date.UTC(annee, numero - 1, 1)).getUTCDay() + 6) % 7;
    for (let vide = 0; vide < decalage; vide++) grille.appendChild(el("span"));
    const nbJours = new Date(Date.UTC(annee, numero, 0)).getUTCDate();
    for (let jour = 1; jour <= nbJours; jour++) {
      const date = `${jours.mois}-${String(jour).padStart(2, "0")}`;
      const couleurs = gagnants.get(date);
      const classes = ["calendrier-jour", date === this._date ? "calendrier-choisi" : "", date === jours.aujourdhui ? "calendrier-aujourdhui" : ""].filter(Boolean).join(" ");
      const bouton = el(
        "button",
        {
          type: "button",
          class: classes,
          "aria-label": dateLocale(date).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }) + (couleurs ? ", joué" : ""),
          "aria-pressed": String(date === this._date),
          disabled: date < jours.premiere || date > jours.aujourdhui ? "" : undefined,
        },
        String(jour),
        // One dot per winner in their colour; an empty dot when the day was played but its winner is still hidden
        el(
          "span",
          { class: "calendrier-points" },
          ...(couleurs ? (couleurs.length > 0 ? couleurs.slice(0, 3).map((couleur) => el("span", { style: `background-color: ${couleur}` })) : [el("span")]) : [])
        )
      );
      bouton.addEventListener("click", () => this.choisir(date));
      grille.appendChild(bouton);
    }

    const titre = new Date(annee, numero - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
    this._calendrier.replaceChildren(
      el(
        "div",
        { class: "calendrier-entete" },
        fleche("‹", "Mois précédent", jours.mois > jours.premiere.slice(0, 7), () => this.chargerMois(decalerMois(jours.mois, -1), false)),
        el("span", { class: "calendrier-mois" }, titre),
        fleche("›", "Mois suivant", jours.mois < jours.aujourdhui.slice(0, 7), () => this.chargerMois(decalerMois(jours.mois, 1), false))
      ),
      grille
    );
  }

  private chargerResultats(): void {
    const demande = ++this._demande;
    Api.requete<ResultatsDuJourApi>("GET", `/groupes/${this._tournoi.id}/resultats/${this._date}`).then(
      (resultats) => {
        // A slower answer for a day the player already left must not replace the current one
        if (demande !== this._demande) return;
        this._resultats.replaceChildren(ResultatsDisplayer.genererEntete(resultats), ResultatsDisplayer.genererTableau(resultats, this._onClicJoueur));
      },
      (raison) => {
        if (demande === this._demande) this.afficherMessage(Api.messageErreur(raison));
      }
    );
  }

  private afficherMessage(message: string): void {
    this._resultats.replaceChildren(el("p", {}, message));
  }
}
