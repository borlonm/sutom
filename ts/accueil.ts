import Api, { AccueilApi, GrilleAccueilApi } from "./api";
import { bouton, el, formaterHandicap, formaterPoints, formaterTemps, pastilleJoueur, rangTexte } from "./dom";
import EspaceJoueur from "./espaceJoueur";
import ResultatsDisplayer from "./resultatsDisplayer";

// Home page and player dashboard: today's grid, practice, tournaments (rank, podium, the day's comparison) and stats.
// The game itself is unchanged: "Résoudre la grille du jour" hides this page and shows the grid.

export interface ActionsAccueil {
  jouer: () => void;
  jouerVeille: () => void;
  entrainement: (source: "hasard" | "archive") => void;
  statsMots: () => void;
}

export default class Accueil {
  private readonly _zone: HTMLElement;

  public constructor(private readonly _espaceJoueur: EspaceJoueur, private readonly _actions: ActionsAccueil) {
    this._zone = el("section", { id: "accueil", "aria-label": "Accueil" });
    const contenu = document.getElementById("contenu") as HTMLElement;
    const entete = contenu.querySelector("header") as HTMLElement;
    entete.insertAdjacentElement("afterend", this._zone);

    // The SUTOM title brings you back home
    const titre = entete.querySelector("h1") as HTMLElement;
    titre.classList.add("titre-accueil");
    titre.setAttribute("role", "link");
    titre.setAttribute("tabindex", "0");
    titre.setAttribute("title", "Accueil");
    const retour = () => this.afficher();
    titre.addEventListener("click", retour);
    titre.addEventListener("keydown", (event) => {
      if (event.key === "Enter") retour();
    });
  }

  public afficher(): void {
    document.body.classList.add("vue-accueil");
    this._zone.innerHTML = "";
    this._zone.appendChild(el("p", { class: "accueil-chargement" }, "Chargement…"));
    Api.requete<AccueilApi>("GET", "/accueil").then(
      (accueil) => {
        this._zone.innerHTML = "";
        if (accueil.joueur) this.dessinerConnecte(accueil);
        else this.dessinerVisiteur(accueil);
      },
      (raison) => {
        this._zone.innerHTML = "";
        this._zone.appendChild(el("p", { class: "formulaire-erreur" }, Api.messageErreur(raison)));
        this._zone.appendChild(bouton("Jouer quand même", () => this.cacher()));
      }
    );
  }

  public cacher(): void {
    document.body.classList.remove("vue-accueil");
  }

  private carte(titre: string | Node, ...contenu: Array<Node | null>): HTMLElement {
    return el("div", { class: "carte-accueil" }, el("h2", {}, titre), ...contenu);
  }

  // --- Visitor ---

  private dessinerVisiteur(accueil: AccueilApi): void {
    this._zone.appendChild(
      this.carte(
        "Le mot du jour, entre amis",
        el("p", {}, "Le même mot que le SUTOM officiel, avec un chrono vérifié par le serveur et un classement entre amis, saison après saison."),
        el(
          "div",
          { class: "accueil-actions" },
          bouton(`Jouer la grille n°${accueil.aujourdhui.numero}`, () => this._actions.jouer(), "bouton bouton-principal"),
          bouton("Se connecter", () => this._espaceJoueur.afficherConnexion(undefined, "connexion"), "bouton bouton-secondaire")
        ),
        el(
          "p",
          { class: "formulaire-aide" },
          "Sans compte, vous pouvez jouer mais rien n'est enregistré. Pour rejoindre un tournoi, ouvrez le lien d'invitation envoyé par un ami."
        )
      )
    );
  }

  // --- Player ---

  private dessinerConnecte(accueil: AccueilApi): void {
    const joueur = accueil.joueur as NonNullable<AccueilApi["joueur"]>;
    const profil = pastilleJoueur(joueur);
    profil.classList.add("pastille-cliquable");
    profil.addEventListener("click", () => this._espaceJoueur.afficherProfil(joueur.id));
    this._zone.appendChild(el("p", { class: "accueil-bonjour" }, "Bonjour ", profil));

    this._zone.appendChild(this.carteGrilleDuJour(accueil.aujourdhui as GrilleAccueilApi, accueil.veille));

    const tournois = accueil.tournois ?? [];
    if (tournois.length === 0) {
      this._zone.appendChild(
        this.carte(
          "Votre tournoi entre amis",
          el("p", {}, "Créez un tournoi, puis envoyez son lien d'invitation à vos amis : classement du jour, saisons, handicaps."),
          el("div", { class: "accueil-actions" }, bouton("Créer un tournoi", () => this._espaceJoueur.afficherGroupes()))
        )
      );
    }
    for (const tournoi of tournois) this._zone.appendChild(this.carteTournoi(tournoi));

    const completion = accueil.completion;
    this._zone.appendChild(
      this.carte(
        "Entraînement",
        el("p", {}, "Autant de mots que vous voulez, chrono compris. Ne compte ni dans les classements ni dans vos statistiques."),
        completion
          ? el(
              "div",
              { class: "completion" },
              el("div", { class: "completion-barre" }, el("div", { class: "completion-remplissage", style: `width: ${completion.pourcentage}%` })),
              el("p", { class: "formulaire-aide" }, `Complétion : ${completion.trouves} des ${completion.total} mots du SUTOM officiel trouvés (${completion.pourcentage.toLocaleString("fr-FR")} %).`)
            )
          : null,
        el(
          "div",
          { class: "accueil-actions" },
          bouton("Un mot au hasard", () => this._actions.entrainement("hasard"), "bouton bouton-secondaire"),
          bouton("Une ancienne grille", () => this._actions.entrainement("archive"), "bouton bouton-secondaire"),
          bouton("Les mots du SUTOM", () => this._actions.statsMots(), "bouton bouton-secondaire")
        )
      )
    );

    if (accueil.stats) this._zone.appendChild(this.carteStats(accueil.stats));
  }

  private carteGrilleDuJour(aujourdhui: GrilleAccueilApi, veille?: GrilleAccueilApi): HTMLElement {
    let ligne: string;
    let action: HTMLElement;
    if (aujourdhui.statut === "trouve") {
      ligne = `Trouvé en ${formaterTemps(aujourdhui.temps)}, en ${aujourdhui.nbEssais} essai${aujourdhui.nbEssais > 1 ? "s" : ""}.`;
      action = bouton("Revoir ma grille", () => this._actions.jouer(), "bouton bouton-secondaire");
    } else if (aujourdhui.statut === "en-cours") {
      ligne = "Le chrono tourne depuis que vous avez commencé.";
      action = bouton("Reprendre la grille", () => this._actions.jouer(), "bouton bouton-principal");
    } else {
      ligne = "Le chrono démarre quand vous cliquez sur Commencer.";
      action = bouton("Résoudre la grille du jour", () => this._actions.jouer(), "bouton bouton-principal");
    }
    const veilleAFinir = veille && veille.statut !== "trouve";
    return this.carte(
      `Grille n°${aujourdhui.numero}`,
      el("p", {}, ligne),
      el(
        "div",
        { class: "accueil-actions" },
        action,
        veilleAFinir ? bouton(`Finir la grille d'hier (n°${(veille as GrilleAccueilApi).numero})`, () => this._actions.jouerVeille(), "bouton bouton-secondaire") : null
      )
    );
  }

  private carteTournoi(tournoi: NonNullable<AccueilApi["tournois"]>[number]): HTMLElement {
    const groupe = { id: tournoi.id, nom: tournoi.nom, estAdmin: tournoi.estAdmin };
    const titre = el("span", {}, tournoi.nom, tournoi.estAdmin ? el("span", { class: "badge" }, "admin") : null);

    const resume = tournoi.saison
      ? el(
          "p",
          {},
          el("strong", {}, tournoi.saison.nom),
          tournoi.rang !== null
            ? ` · vous êtes ${rangTexte(tournoi.rang)} sur ${tournoi.nbMembres} avec ${formaterPoints(tournoi.points)} pt` +
                (tournoi.handicap !== 0 ? ` (handicap ${formaterHandicap(tournoi.handicap)})` : "")
            : ""
        )
      : el("p", {}, tournoi.estAdmin ? "Pas de saison en cours : créez-en une pour lancer le classement." : "Pas de saison en cours.");

    const podium =
      tournoi.podium.length > 0 && tournoi.saison
        ? el(
            "ol",
            { class: "accueil-podium" },
            ...tournoi.podium.map((ligne) =>
              el("li", {}, ["🥇", "🥈", "🥉"][ligne.rang - 1] ?? `${ligne.rang}.`, " ", pastilleJoueur(ligne), ` ${formaterPoints(ligne.points)} pt`)
            )
          )
        : null;

    // The day's comparison: full results once the player found the word, otherwise how many found it (no spoiler)
    const jour = tournoi.jour.resultats
      ? el("div", { class: "accueil-jour" }, el("h3", {}, "Aujourd'hui"), ResultatsDisplayer.genererTableau(tournoi.jour.resultats, (id) => this._espaceJoueur.afficherProfil(id)))
      : el(
          "p",
          { class: "accueil-jour" },
          `Aujourd'hui : ${tournoi.jour.nbTrouves} sur ${tournoi.nbMembres} ${tournoi.jour.nbTrouves > 1 ? "ont" : "a"} trouvé. Trouvez le mot pour voir leurs temps.`
        );

    // End of season (#20): podium of the season that just ended, and who owes the apéro (#19)
    const finDeSaison = tournoi.finDeSaison
      ? el(
          "div",
          { class: "fin-de-saison" },
          el("h3", {}, `🏆 Fin de « ${tournoi.finDeSaison.saison.nom} »`),
          el(
            "ol",
            { class: "accueil-podium" },
            ...tournoi.finDeSaison.podium.map((ligne) =>
              el("li", {}, ["🥇", "🥈", "🥉"][ligne.rang - 1] ?? `${ligne.rang}.`, " ", pastilleJoueur(ligne), ` ${formaterPoints(ligne.points)} pt`)
            )
          ),
          tournoi.finDeSaison.apero ? el("p", {}, "🍻 ", pastilleJoueur(tournoi.finDeSaison.apero), " doit l'apéro !") : null
        )
      : null;
    const apero = tournoi.apero
      ? el("p", { class: "banniere-apero" }, "🍻 Pour l'instant, c'est ", pastilleJoueur(tournoi.apero), " qui paie l'apéro.")
      : null;

    return this.carte(
      titre,
      finDeSaison,
      resume,
      podium,
      apero,
      jour,
      el(
        "div",
        { class: "accueil-actions" },
        bouton("Classement", () => this._espaceJoueur.afficherClassement(groupe, "courante")),
        bouton(tournoi.estAdmin ? "Saisons et handicaps" : "Saisons", () => this._espaceJoueur.afficherSaisons(groupe), "bouton bouton-secondaire"),
        bouton(tournoi.estAdmin ? "Membres et invitations" : "Membres", () => this._espaceJoueur.afficherGroupes(), "bouton bouton-secondaire")
      )
    );
  }

  private carteStats(stats: NonNullable<AccueilApi["stats"]>): HTMLElement {
    const caseStat = (valeur: string, libelle: string) =>
      el("div", { class: "stats-numerique-case" }, el("div", { class: "stats-numerique-case-valeur" }, valeur), el("div", { class: "stats-numerique-case-libelle" }, libelle));
    return this.carte(
      "Mes statistiques",
      el(
        "div",
        { class: "stats-numeriques-area" },
        caseStat(String(stats.nbTrouvees), "Mots trouvés"),
        caseStat(String(stats.serieActuelle), "Série en cours"),
        caseStat(String(stats.meilleureSerie), "Meilleure série"),
        caseStat(formaterTemps(stats.tempsMoyen), "Temps moyen"),
        caseStat(formaterTemps(stats.tempsMedian), "Temps médian"),
        caseStat(formaterTemps(stats.meilleurTemps), "Record")
      )
    );
  }
}
