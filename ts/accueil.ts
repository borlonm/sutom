import Api, { AccueilApi, GrilleAccueilApi, Joueur } from "./api";
import { bouton, el, formaterHandicap, formaterPoints, formaterTemps, pastilleJoueur, rangTexte } from "./dom";
import EspaceJoueur from "./espaceJoueur";
import ResultatsDisplayer from "./resultatsDisplayer";

// Home page and player dashboard: today's grid, practice, tournaments (rank, podium, the day's comparison) and stats.
// The game itself is unchanged: "Résoudre la grille du jour" hides this page and shows the grid.
// Look: the game's own (same column, colours and font), so going from one to the other is seamless.

export interface ActionsAccueil {
  jouer: () => void;
  jouerVeille: () => void;
  entrainement: (source: "hasard" | "archive") => void;
  statsMots: () => void;
}

type Tournoi = NonNullable<AccueilApi["tournois"]>[number];
type LignePodium = Joueur & { rang: number; points: number };

const SVG = "http://www.w3.org/2000/svg";

// A glass, for the apéro (drawn, not an emoji, so it looks the same everywhere)
function iconeApero(): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icone-apero");
  for (const d of ["M8 3h8l-1 9a3 3 0 0 1-6 0z", "M12 15v6M8 21h8"]) {
    const trait = document.createElementNS(SVG, "path");
    trait.setAttribute("d", d);
    svg.appendChild(trait);
  }
  return svg;
}

function dateLongue(date: string): string {
  const [annee, mois, jour] = date.split("-").map(Number);
  return new Date(annee, mois - 1, jour).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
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

  private section(titre: string | Node, aCote: Node | null, ...contenu: Array<Node | null>): HTMLElement {
    return el("section", { class: "accueil-section" }, el("div", { class: "accueil-section-titre" }, el("h2", {}, titre), aCote), ...contenu);
  }

  // Today's grid as the blue block the game itself opens on
  private blocGrille(grille: { numero: number; date: string }, ...contenu: Array<Node | null>): HTMLElement {
    return el(
      "div",
      { class: "accueil-grille" },
      el("h2", {}, `Grille n°${grille.numero}`),
      el("p", { class: "accueil-grille-date" }, dateLongue(grille.date)),
      ...contenu
    );
  }

  // --- Visitor ---

  private dessinerVisiteur(accueil: AccueilApi): void {
    this._zone.appendChild(el("p", { class: "accueil-bonjour" }, "Le mot du jour, entre amis"));
    this._zone.appendChild(
      this.blocGrille(
        accueil.aujourdhui,
        bouton("Jouer", () => this._actions.jouer(), "bouton bouton-commencer"),
        bouton("Se connecter", () => this._espaceJoueur.afficherConnexion(undefined, "connexion"), "bouton-lien")
      )
    );
    this._zone.appendChild(
      el(
        "p",
        { class: "accueil-doux" },
        "Le même mot que le SUTOM officiel, avec un chrono vérifié par le serveur et un classement entre amis. Sans compte, vous pouvez jouer mais rien n'est enregistré. Pour rejoindre un tournoi, ouvrez le lien d'invitation envoyé par un ami."
      )
    );
  }

  // --- Player ---

  private dessinerConnecte(accueil: AccueilApi): void {
    const joueur = accueil.joueur as Joueur;
    this.grilleDuJour(joueur, accueil.aujourdhui as GrilleAccueilApi, accueil.veille);
    if (accueil.stats) this._zone.appendChild(this.tuilesStats(accueil.stats));

    const tournois = accueil.tournois ?? [];
    for (const tournoi of tournois) this._zone.appendChild(this.sectionTournoi(tournoi));
    if (tournois.length === 0) {
      this._zone.appendChild(
        this.section(
          "Votre tournoi entre amis",
          null,
          el("p", {}, "Créez un tournoi, puis envoyez son lien d'invitation à vos amis : classement du jour, saisons, handicaps."),
          el("div", { class: "accueil-actions" }, bouton("Créer un tournoi", () => this._espaceJoueur.afficherGroupes()))
        )
      );
    }

    this._zone.appendChild(this.sectionEntrainement(accueil.completion));
    if (tournois.length > 0) this._zone.appendChild(bouton("Créer un autre tournoi", () => this._espaceJoueur.afficherGroupes(), "bouton-lien accueil-lien-fin"));
  }

  private grilleDuJour(joueur: Joueur, aujourdhui: GrilleAccueilApi, veille?: GrilleAccueilApi): void {
    let ligne: string;
    let libelle: string;
    if (aujourdhui.statut === "trouve") {
      ligne = `Trouvé en ${formaterTemps(aujourdhui.temps)}, en ${aujourdhui.nbEssais} essai${aujourdhui.nbEssais > 1 ? "s" : ""}.`;
      libelle = "Revoir ma grille";
    } else if (aujourdhui.statut === "en-cours") {
      ligne = "Le chrono tourne depuis que vous avez commencé.";
      libelle = "Reprendre";
    } else {
      ligne = "Le chrono démarre quand vous cliquez sur Commencer.";
      libelle = "Jouer";
    }
    const profil = pastilleJoueur(joueur);
    profil.classList.add("pastille-cliquable");
    profil.setAttribute("role", "link");
    profil.setAttribute("tabindex", "0");
    profil.addEventListener("click", () => this._espaceJoueur.afficherProfil(joueur.id));
    profil.addEventListener("keydown", (event) => {
      if (event.key === "Enter") this._espaceJoueur.afficherProfil(joueur.id);
    });
    const veilleAFinir = veille && veille.statut !== "trouve";
    this._zone.appendChild(el("p", { class: "accueil-bonjour" }, "Bonjour ", profil));
    this._zone.appendChild(
      this.blocGrille(
        aujourdhui,
        el("p", {}, ligne),
        bouton(libelle, () => this._actions.jouer(), "bouton bouton-commencer"),
        veilleAFinir ? bouton(`Finir la grille d'hier (n°${(veille as GrilleAccueilApi).numero})`, () => this._actions.jouerVeille(), "bouton-lien") : null
      )
    );
  }

  // Podium as bars: 2nd, 1st, 3rd from left to right, the bar's height by place
  private podium(lignes: Array<LignePodium>): HTMLElement {
    const ordre = [lignes[1], lignes[0], lignes[2]].filter((ligne): ligne is LignePodium => ligne !== undefined);
    return el(
      "ol",
      { class: "podium", "aria-label": "Podium" },
      ...ordre.map((ligne) =>
        el(
          "li",
          { class: `podium-marche podium-${Math.min(lignes.indexOf(ligne) + 1, 3)}` },
          pastilleJoueur(ligne),
          el("span", { class: "podium-barre" }, el("span", { class: "chiffre" }, formaterPoints(ligne.points)), el("span", { class: "podium-rang" }, rangTexte(ligne.rang)))
        )
      )
    );
  }

  private sectionTournoi(tournoi: Tournoi): HTMLElement {
    const groupe = { id: tournoi.id, nom: tournoi.nom, estAdmin: tournoi.estAdmin };
    const titre = el("span", {}, tournoi.nom, tournoi.estAdmin ? el("span", { class: "badge" }, "admin") : null);
    const place =
      tournoi.saison && tournoi.rang !== null ? el("span", {}, `${rangTexte(tournoi.rang)} sur ${tournoi.nbMembres} · ${formaterPoints(tournoi.points)} pt`) : null;

    const saison = tournoi.saison
      ? el("p", { class: "accueil-doux" }, tournoi.saison.nom, tournoi.handicap !== 0 ? ` · votre handicap ${formaterHandicap(tournoi.handicap)}` : "")
      : el("p", {}, tournoi.estAdmin ? "Pas de saison en cours : créez-en une pour lancer le classement." : "Pas de saison en cours.");

    const podium = tournoi.podium.length > 0 && tournoi.saison ? this.podium(tournoi.podium) : null;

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
          el("h3", {}, `Fin de « ${tournoi.finDeSaison.saison.nom} »`),
          this.podium(tournoi.finDeSaison.podium),
          tournoi.finDeSaison.apero ? el("p", { class: "bandeau-apero" }, iconeApero(), pastilleJoueur(tournoi.finDeSaison.apero), " doit l'apéro !") : null
        )
      : null;
    const apero = tournoi.apero ? el("p", { class: "bandeau-apero" }, iconeApero(), "En dernière place, ", pastilleJoueur(tournoi.apero), " paie l'apéro.") : null;

    return this.section(
      titre,
      place,
      finDeSaison,
      saison,
      podium,
      jour,
      apero,
      el(
        "div",
        { class: "accueil-actions" },
        bouton("Classement", () => this._espaceJoueur.afficherClassement(groupe, "courante")),
        bouton(tournoi.estAdmin ? "Saisons et handicaps" : "Saisons", () => this._espaceJoueur.afficherSaisons(groupe), "bouton bouton-secondaire"),
        bouton(tournoi.estAdmin ? "Membres et invitations" : "Membres", () => this._espaceJoueur.afficherGroupes(), "bouton bouton-secondaire")
      )
    );
  }

  private sectionEntrainement(completion: AccueilApi["completion"]): HTMLElement {
    return this.section(
      "Entraînement",
      null,
      el("p", {}, "Des mots que SUTOM pourrait tirer, chrono compris. Ne compte ni dans les classements ni dans vos statistiques."),
      el(
        "div",
        { class: "accueil-actions" },
        bouton("Un mot au hasard", () => this._actions.entrainement("hasard")),
        bouton("Une ancienne grille", () => this._actions.entrainement("archive"), "bouton bouton-secondaire"),
        bouton("Les mots du SUTOM", () => this._actions.statsMots(), "bouton bouton-secondaire")
      ),
      completion
        ? el(
            "div",
            { class: "completion" },
            el("div", { class: "completion-barre" }, el("div", { class: "completion-remplissage", style: `width: ${completion.pourcentage}%` })),
            el("p", { class: "accueil-doux" }, `Anciennes grilles : ${completion.trouves} des ${completion.total} mots du SUTOM officiel trouvés (${completion.pourcentage.toLocaleString("fr-FR")} %).`)
          )
        : null
    );
  }

  private tuilesStats(stats: NonNullable<AccueilApi["stats"]>): HTMLElement {
    const tuile = (valeur: string, libelle: string) => el("div", { class: "tuile" }, el("span", { class: "tuile-valeur chiffre" }, valeur), el("span", { class: "tuile-libelle" }, libelle));
    return el(
      "div",
      { class: "accueil-tuiles", role: "group", "aria-label": "Mes statistiques" },
      tuile(formaterTemps(stats.meilleurTemps), "Record"),
      tuile(formaterTemps(stats.tempsMoyen), "Temps moyen"),
      tuile(formaterTemps(stats.tempsMedian), "Temps médian"),
      tuile(String(stats.nbTrouvees), "Mots trouvés"),
      tuile(String(stats.serieActuelle), "Série en cours"),
      tuile(String(stats.meilleureSerie), "Meilleure série")
    );
  }
}
