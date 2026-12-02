import Api, { ResultatLettreApi } from "./api";
import { bouton, el, lienDefinition } from "./dom";
import PanelManager from "./panelManager";

// Practice (#1): a random word, or a past official grid not found yet (counts toward the completion, #34).
// Never counted in rankings or stats; giving up is allowed.

type Source = "hasard" | "archive";

interface PartieEntrainement {
  id: number;
  source: Source;
  longueur: number;
  premiereLettre: string;
  numero: number | null;
}

export default class Entrainement {
  public constructor(private readonly _panelManager: PanelManager) {}

  public ouvrir(source: Source): void {
    this.afficher(el("p", {}, "Préparation d'un mot…"));
    Api.requete<PartieEntrainement>("POST", "/entrainements", { source }).then(
      (partie) => this.jouer(partie),
      (raison) => this.afficher(el("div", { class: "espace-joueur" }, el("p", {}, Api.messageErreur(raison)), this.boutonsNouveau()))
    );
  }

  private afficher(contenu: HTMLElement): void {
    this._panelManager.setContenuHtmlElement("Entraînement", contenu);
    this._panelManager.setClasses(["espace-joueur-panel"]);
    this._panelManager.afficherPanel();
  }

  private boutonsNouveau(): HTMLElement {
    return el(
      "div",
      { class: "formulaire-actions" },
      bouton("Un mot au hasard", () => this.ouvrir("hasard")),
      bouton("Une ancienne grille", () => this.ouvrir("archive"), "bouton bouton-secondaire")
    );
  }

  private ligne(resultats: Array<ResultatLettreApi>): HTMLElement {
    return el("tr", {}, ...resultats.map((resultat) => el("td", { class: `resultat ${resultat.statut}` }, resultat.lettre)));
  }

  private jouer(partie: PartieEntrainement): void {
    const indice = el(
      "tr",
      {},
      el("td", { class: "resultat bien-place" }, partie.premiereLettre),
      ...Array.from({ length: partie.longueur - 1 }, () => el("td", { class: "resultat" }, "."))
    );
    const grille = el("table", {}, indice);
    const champ = el("input", {
      type: "text",
      id: "entrainement-mot",
      maxlength: String(partie.longueur),
      autocomplete: "off",
      autocapitalize: "characters",
      spellcheck: "false",
      placeholder: `${partie.premiereLettre}${"·".repeat(partie.longueur - 1)}`,
      "aria-label": "Votre proposition",
    });
    const erreur = el("p", { class: "formulaire-erreur", role: "alert" });
    const fin = el("div", { class: "entrainement-fin" });
    let nbEssais = 0;

    const terminer = (mot: string, trouve: boolean) => {
      formulaire.remove();
      fin.appendChild(
        el(
          "p",
          {},
          trouve ? `Trouvé en ${nbEssais} essai${nbEssais > 1 ? "s" : ""} : ` : "Le mot était ",
          el("strong", {}, mot),
          " (",
          lienDefinition(mot),
          ")",
          trouve && partie.source === "archive" ? " · compte pour votre complétion." : "."
        )
      );
      fin.appendChild(this.boutonsNouveau());
    };

    const formulaire = el(
      "form",
      { class: "formulaire" },
      el("label", { for: "entrainement-mot" }, `Mot de ${partie.longueur} lettres, commençant par ${partie.premiereLettre}`),
      champ,
      erreur,
      el(
        "div",
        { class: "formulaire-actions" },
        el("button", { type: "submit", class: "bouton bouton-principal" }, "Valider"),
        bouton(
          "Abandonner",
          () =>
            Api.requete<{ mot: string }>("POST", `/entrainements/${partie.id}/abandon`).then(
              ({ mot }) => terminer(mot, false),
              (raison) => (erreur.textContent = Api.messageErreur(raison))
            ),
          "bouton bouton-secondaire"
        )
      )
    );
    formulaire.addEventListener("submit", (event) => {
      event.preventDefault();
      erreur.textContent = "";
      Api.requete<{ resultats: Array<ResultatLettreApi>; trouve: boolean; mot?: string }>("POST", `/entrainements/${partie.id}/essais`, { mot: champ.value }).then(
        (reponse) => {
          nbEssais++;
          grille.insertBefore(this.ligne(reponse.resultats), indice);
          // The hint line keeps the letters already found in the right place, like the real game
          reponse.resultats.forEach((resultat, position) => {
            if (resultat.statut !== "bien-place") return;
            const cellule = indice.children[position] as HTMLElement;
            cellule.textContent = resultat.lettre;
            cellule.className = "resultat bien-place";
          });
          champ.value = "";
          if (reponse.trouve) terminer(reponse.mot as string, true);
          else champ.focus();
        },
        (raison) => (erreur.textContent = Api.messageErreur(raison))
      );
    });

    // Guesses stack above the hint line, newest at the bottom
    grille.removeChild(indice);
    grille.appendChild(indice);

    this.afficher(
      el(
        "div",
        { class: "espace-joueur entrainement" },
        el("p", { class: "formulaire-aide" }, partie.source === "archive" ? `Ancienne grille n°${partie.numero} du SUTOM officiel.` : "Un mot au hasard parmi les mots acceptés."),
        el("div", { class: "grille mini-grille" }, grille),
        formulaire,
        fin
      )
    );
    champ.focus();
  }
}
