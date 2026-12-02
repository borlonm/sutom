import Api from "./api";
import { el, formaterDate, lienDefinition } from "./dom";
import PanelManager from "./panelManager";

// Statistics about all the official words that came out (#33)

interface StatsMotsApi {
  premiere: string | null;
  derniere: string | null;
  total: number;
  distincts: number;
  parLongueur: Array<{ valeur: number; nb: number }>;
  premieresLettres: Array<{ valeur: string; nb: number }>;
  lettres: Array<{ valeur: string; nb: number; pourcentage: number }>;
  repetes: Array<{ mot: string; dates: Array<{ date: string; numero: number }> }>;
  lettresRepetees: Array<{ date: string; numero: number; mot: string; repetition: number }>;
}

export default class StatsMots {
  public constructor(private readonly _panelManager: PanelManager) {}

  public ouvrir(): void {
    this.afficher(el("p", {}, "Chargement…"));
    Api.requete<StatsMotsApi>("GET", "/mots/statistiques").then(
      (stats) => this.afficher(this.contenu(stats)),
      (raison) => this.afficher(el("p", {}, Api.messageErreur(raison)))
    );
  }

  private afficher(contenu: HTMLElement): void {
    this._panelManager.setContenuHtmlElement("Les mots du SUTOM", contenu);
    this._panelManager.setClasses(["espace-joueur-panel"]);
    this._panelManager.afficherPanel();
  }

  // Horizontal bars, the longest one full width
  private barres(lignes: Array<{ libelle: string; nb: number; texte: string }>): HTMLElement {
    const max = Math.max(1, ...lignes.map((ligne) => ligne.nb));
    return el(
      "div",
      { class: "barres" },
      ...lignes.map((ligne) =>
        el(
          "div",
          { class: "barre-ligne" },
          el("span", { class: "barre-libelle" }, ligne.libelle),
          el("span", { class: "barre" }, el("span", { class: "barre-remplissage", style: `width: ${(100 * ligne.nb) / max}%` })),
          el("span", { class: "barre-valeur" }, ligne.texte)
        )
      )
    );
  }

  private contenu(stats: StatsMotsApi): HTMLElement {
    if (stats.total === 0) return el("p", {}, "Aucun mot pour le moment.");
    const recherche = el("input", { type: "text", id: "mots-recherche", placeholder: "Un mot ou son début", autocomplete: "off", "aria-label": "Chercher un mot" });
    const resultats = el("div", { class: "mots-recherche-resultats" });
    let minuterie: number | undefined;
    recherche.addEventListener("input", () => {
      window.clearTimeout(minuterie);
      minuterie = window.setTimeout(() => {
        resultats.innerHTML = "";
        if (recherche.value.trim().length < 2) return;
        Api.requete<{ resultats: Array<{ date: string; numero: number; mot: string }> }>("GET", `/mots/recherche?mot=${encodeURIComponent(recherche.value.trim())}`).then(
          ({ resultats: trouves }) => {
            resultats.innerHTML = "";
            resultats.appendChild(
              trouves.length === 0
                ? el("p", { class: "formulaire-aide" }, "Jamais sorti (ou pas encore).")
                : el("ul", {}, ...trouves.map((ligne) => el("li", {}, el("strong", {}, ligne.mot), ` · n°${ligne.numero} · ${formaterDate(ligne.date)} (`, lienDefinition(ligne.mot), ")")))
            );
          },
          (raison) => (resultats.textContent = Api.messageErreur(raison))
        );
      }, 300);
    });

    return el(
      "div",
      { class: "espace-joueur stats-mots" },
      el(
        "p",
        {},
        el("strong", {}, String(stats.total)),
        ` grilles du ${formaterDate(stats.premiere as string)} au ${formaterDate(stats.derniere as string)}, `,
        el("strong", {}, String(stats.distincts)),
        " mots différents. Aujourd'hui et hier ne sont pas comptés : ils se jouent encore."
      ),
      el("h3", {}, "Chercher un mot"),
      recherche,
      resultats,
      el("h3", {}, "Longueur des mots"),
      this.barres(stats.parLongueur.map((ligne) => ({ libelle: `${ligne.valeur} lettres`, nb: ligne.nb, texte: String(ligne.nb) }))),
      el("h3", {}, "Première lettre"),
      this.barres(stats.premieresLettres.slice(0, 10).map((ligne) => ({ libelle: ligne.valeur, nb: ligne.nb, texte: String(ligne.nb) }))),
      el("h3", {}, "Lettres les plus fréquentes"),
      this.barres(stats.lettres.slice(0, 10).map((ligne) => ({ libelle: ligne.valeur, nb: ligne.nb, texte: `${ligne.pourcentage.toLocaleString("fr-FR")} %` }))),
      stats.repetes.length > 0 ? el("h3", {}, `Sortis plusieurs fois (${stats.repetes.length})`) : null,
      stats.repetes.length > 0
        ? el("ul", {}, ...stats.repetes.map((ligne) => el("li", {}, el("strong", {}, ligne.mot), " · ", ligne.dates.map((date) => `n°${date.numero}`).join(", "))))
        : null,
      el("h3", {}, "Le plus de lettres répétées"),
      el("ul", {}, ...stats.lettresRepetees.map((ligne) => el("li", {}, el("strong", {}, ligne.mot), ` · ${ligne.repetition} fois la même lettre · n°${ligne.numero}`)))
    );
  }
}
