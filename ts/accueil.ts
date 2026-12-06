import Api, { AccueilApi, GrilleAccueilApi, Joueur } from "./api";
import { bouton, el, formaterHandicap, formaterPoints, formaterTemps, pastilleJoueur, rangTexte } from "./dom";
import EspaceJoueur from "./espaceJoueur";
import ResultatsDisplayer from "./resultatsDisplayer";

// Home page and player dashboard: today's grid, practice, tournaments (rank, podium, the day's comparison) and stats.
// The game itself is unchanged: "Résoudre la grille du jour" hides this page and shows the grid.
// Look (#64): one column on a phone; on a computer, today's grid across the top, tournaments on the left, the rest on the right.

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

  private carte(classe: string, titre: string | Node | null, ...contenu: Array<Node | null>): HTMLElement {
    return el("div", { class: `carte-accueil ${classe}` }, titre === null ? null : el("h2", {}, titre), ...contenu);
  }

  // --- Visitor ---

  private dessinerVisiteur(accueil: AccueilApi): void {
    this._zone.appendChild(
      el(
        "div",
        { class: "accueil-hero" },
        el("span", { class: "accueil-surtitre" }, `Grille n°${accueil.aujourdhui.numero} · ${dateLongue(accueil.aujourdhui.date)}`),
        el("h2", {}, "Le mot du jour, entre amis"),
        el("p", {}, "Le même mot que le SUTOM officiel, avec un chrono vérifié par le serveur et un classement entre amis, saison après saison."),
        el(
          "div",
          { class: "accueil-actions" },
          bouton(`Jouer la grille n°${accueil.aujourdhui.numero}`, () => this._actions.jouer(), "bouton bouton-hero"),
          bouton("Se connecter", () => this._espaceJoueur.afficherConnexion(undefined, "connexion"), "bouton bouton-hero-secondaire")
        ),
        el("p", { class: "accueil-hero-aide" }, "Sans compte, vous pouvez jouer mais rien n'est enregistré. Pour rejoindre un tournoi, ouvrez le lien d'invitation envoyé par un ami.")
      )
    );
  }

  // --- Player ---

  private dessinerConnecte(accueil: AccueilApi): void {
    const joueur = accueil.joueur as Joueur;
    this._zone.appendChild(this.carteGrilleDuJour(joueur, accueil.aujourdhui as GrilleAccueilApi, accueil.veille));
    if (accueil.stats) this._zone.appendChild(this.tuilesStats(accueil.stats));

    const tournois = accueil.tournois ?? [];
    const zoneTournois = el(
      "div",
      { class: "accueil-tournois" },
      el(
        "div",
        { class: "accueil-section-titre" },
        el("h2", {}, tournois.length > 1 ? "Mes tournois" : "Mon tournoi"),
        tournois.length > 0 ? bouton("Créer un tournoi", () => this._espaceJoueur.afficherGroupes(), "bouton-lien") : null
      )
    );
    if (tournois.length === 0) {
      zoneTournois.appendChild(
        this.carte(
          "carte-tournoi",
          "Votre tournoi entre amis",
          el("p", {}, "Créez un tournoi, puis envoyez son lien d'invitation à vos amis : classement du jour, saisons, handicaps."),
          el("div", { class: "accueil-actions" }, bouton("Créer un tournoi", () => this._espaceJoueur.afficherGroupes(), "bouton bouton-principal"))
        )
      );
    }
    for (const tournoi of tournois) zoneTournois.appendChild(this.carteTournoi(tournoi));
    this._zone.appendChild(zoneTournois);

    this._zone.appendChild(this.carteEntrainement(accueil.completion));
  }

  private carteGrilleDuJour(joueur: Joueur, aujourdhui: GrilleAccueilApi, veille?: GrilleAccueilApi): HTMLElement {
    let ligne: string;
    let action: HTMLElement;
    if (aujourdhui.statut === "trouve") {
      ligne = `Trouvé en ${formaterTemps(aujourdhui.temps)}, en ${aujourdhui.nbEssais} essai${aujourdhui.nbEssais > 1 ? "s" : ""}.`;
      action = bouton("Revoir ma grille", () => this._actions.jouer(), "bouton bouton-hero");
    } else if (aujourdhui.statut === "en-cours") {
      ligne = "Le chrono tourne depuis que vous avez commencé.";
      action = bouton("Reprendre la grille", () => this._actions.jouer(), "bouton bouton-hero");
    } else {
      ligne = "Le chrono démarre quand vous cliquez sur Commencer.";
      action = bouton("Résoudre la grille du jour", () => this._actions.jouer(), "bouton bouton-hero");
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
    return el(
      "div",
      { class: "accueil-hero" },
      el("span", { class: "accueil-surtitre" }, `Grille n°${aujourdhui.numero} · ${dateLongue(aujourdhui.date)}`),
      el("h2", {}, "Bonjour ", profil),
      el("p", {}, ligne),
      el(
        "div",
        { class: "accueil-actions" },
        action,
        veilleAFinir
          ? bouton(`Finir la grille d'hier (n°${(veille as GrilleAccueilApi).numero})`, () => this._actions.jouerVeille(), "bouton bouton-hero-secondaire")
          : null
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

  private carteTournoi(tournoi: Tournoi): HTMLElement {
    const groupe = { id: tournoi.id, nom: tournoi.nom, estAdmin: tournoi.estAdmin };
    const titre = el("span", { class: "carte-tournoi-nom" }, tournoi.nom, tournoi.estAdmin ? el("span", { class: "badge" }, "admin") : null);
    const place =
      tournoi.saison && tournoi.rang !== null ? el("span", { class: "carte-tournoi-place" }, `${rangTexte(tournoi.rang)} sur ${tournoi.nbMembres} · ${formaterPoints(tournoi.points)} pt`) : null;

    const saison = tournoi.saison
      ? el("p", { class: "carte-tournoi-saison" }, tournoi.saison.nom, tournoi.handicap !== 0 ? ` · votre handicap ${formaterHandicap(tournoi.handicap)}` : "")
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

    return el(
      "div",
      { class: "carte-accueil carte-tournoi" },
      el("div", { class: "carte-tournoi-entete" }, el("h2", {}, titre), place),
      el(
        "div",
        { class: "carte-tournoi-corps" },
        finDeSaison,
        saison,
        podium,
        jour,
        el(
          "div",
          { class: "accueil-actions" },
          bouton("Classement", () => this._espaceJoueur.afficherClassement(groupe, "courante"), "bouton bouton-principal"),
          bouton(tournoi.estAdmin ? "Saisons et handicaps" : "Saisons", () => this._espaceJoueur.afficherSaisons(groupe), "bouton bouton-secondaire"),
          bouton(tournoi.estAdmin ? "Membres et invitations" : "Membres", () => this._espaceJoueur.afficherGroupes(), "bouton bouton-secondaire")
        )
      ),
      apero
    );
  }

  private carteEntrainement(completion: AccueilApi["completion"]): HTMLElement {
    return this.carte(
      "carte-entrainement",
      "Entraînement",
      el("p", {}, "Des mots que SUTOM pourrait tirer, autant que vous voulez, chrono compris. Ne compte ni dans les classements ni dans vos statistiques."),
      el(
        "div",
        { class: "accueil-actions" },
        bouton("Un mot au hasard", () => this._actions.entrainement("hasard"), "bouton bouton-principal"),
        bouton("Une ancienne grille", () => this._actions.entrainement("archive"), "bouton bouton-secondaire"),
        bouton("Les mots du SUTOM", () => this._actions.statsMots(), "bouton bouton-secondaire")
      ),
      completion
        ? el(
            "div",
            { class: "completion" },
            el("div", { class: "completion-barre" }, el("div", { class: "completion-remplissage", style: `width: ${completion.pourcentage}%` })),
            el("p", { class: "formulaire-aide" }, `Anciennes grilles : ${completion.trouves} des ${completion.total} mots du SUTOM officiel trouvés (${completion.pourcentage.toLocaleString("fr-FR")} %).`)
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
