import Api, { ClassementApi, Joueur, LigneClassementApi, SaisonApi } from "./api";
import { bouton, el, formaterDate, formaterHandicap, formaterPoints, formaterTemps, pastilleJoueur } from "./dom";
import NotificationMessage from "./notificationMessage";

// Screens of a friends' tournament: ranking (#15), seasons and handicaps (#11, #13)

interface Colonne {
  titre: string;
  aide: string;
  valeur: (ligne: LigneClassementApi) => number | null;
  texte: (ligne: LigneClassementApi) => string;
  // true: the bigger the better; false: the smaller the better; null: not colored
  plusGrandMieux: boolean | null;
}

const COLONNES: Array<Colonne> = [
  { titre: "Pts", aide: "Total de points", valeur: (l) => l.points, texte: (l) => formaterPoints(l.points), plusGrandMieux: true },
  { titre: "Moy./jour", aide: "Points par jour du tournoi (un MISS compte 0)", valeur: (l) => l.averagePerDay, texte: (l) => formaterPoints(l.averagePerDay), plusGrandMieux: true },
  { titre: "Moy./joué", aide: "Points par jour joué", valeur: (l) => l.averagePerPlayedDay, texte: (l) => formaterPoints(l.averagePerPlayedDay), plusGrandMieux: true },
  { titre: "👑", aide: "Victoires du jour", valeur: (l) => l.wins, texte: (l) => String(l.wins), plusGrandMieux: true },
  { titre: "MISS", aide: "Jours sans trouver le mot", valeur: (l) => l.miss, texte: (l) => String(l.miss), plusGrandMieux: false },
  { titre: "Temps moy.", aide: "Temps moyen", valeur: (l) => l.averageTime, texte: (l) => formaterTemps(l.averageTime), plusGrandMieux: false },
  { titre: "Médian", aide: "Temps médian", valeur: (l) => l.medianTime, texte: (l) => formaterTemps(l.medianTime), plusGrandMieux: false },
  { titre: "Record", aide: "Meilleur temps", valeur: (l) => l.bestTime, texte: (l) => formaterTemps(l.bestTime), plusGrandMieux: false },
  { titre: "Hcp", aide: "Handicap actuel", valeur: (l) => l.handicap, texte: (l) => formaterHandicap(l.handicap), plusGrandMieux: null },
];

const COLONNE_SAISONS: Colonne = {
  titre: "🏆",
  aide: "Saisons gagnées",
  valeur: (l) => l.seasonsWon ?? 0,
  texte: (l) => String(l.seasonsWon ?? 0),
  plusGrandMieux: true,
};

// Green (best) → red (worst) along a column, like the Google Sheet
function couleur(valeur: number | null, valeurs: Array<number>, plusGrandMieux: boolean): string | undefined {
  if (valeur === null || valeurs.length < 2) return undefined;
  const min = Math.min(...valeurs);
  const max = Math.max(...valeurs);
  if (max === min) return undefined;
  const position = (valeur - min) / (max - min);
  const qualite = plusGrandMieux ? position : 1 - position;
  return `hsl(${Math.round(120 * qualite)}, 55%, 30%)`;
}

export function tableauClassement(classement: ClassementApi, onJoueur: (id: number) => void, triInitial = 0): HTMLElement {
  const colonnes = classement.periode.type === "tout" ? [...COLONNES, COLONNE_SAISONS] : COLONNES;
  const zone = el("div", { class: "tableau-defilant" });
  let tri = triInitial;

  const dessiner = () => {
    const colonne = colonnes[tri];
    const lignes = classement.lignes.slice().sort((a, b) => {
      const va = colonne.valeur(a);
      const vb = colonne.valeur(b);
      if (va === null) return 1;
      if (vb === null) return -1;
      return colonne.plusGrandMieux === false ? va - vb : vb - va;
    });

    const entete = el(
      "tr",
      {},
      el("th", {}, "#"),
      el("th", {}, "Joueur"),
      ...colonnes.map((c, index) => {
        const th = el("th", { title: c.aide, class: index === tri ? "colonne-triee" : "colonne-triable" }, c.titre);
        th.addEventListener("click", () => {
          tri = index;
          dessiner();
        });
        return th;
      })
    );

    const corps = lignes.map((ligne) => {
      const pseudo = pastilleJoueur(ligne);
      pseudo.classList.add("pastille-cliquable");
      pseudo.addEventListener("click", () => onJoueur(ligne.id));
      return el(
        "tr",
        { class: ligne.rank === 1 && ligne.points > 0 ? "resultats-gagnant" : undefined },
        el("td", { class: "classement-rang" }, String(ligne.rank)),
        el("td", {}, pseudo),
        ...colonnes.map((c) => {
          const valeurs = classement.lignes.map(c.valeur).filter((v): v is number => v !== null);
          const fond = c.plusGrandMieux === null ? undefined : couleur(c.valeur(ligne), valeurs, c.plusGrandMieux);
          return el("td", { class: "classement-valeur", style: fond ? `background-color: ${fond}` : undefined }, c.texte(ligne));
        })
      );
    });

    zone.innerHTML = "";
    zone.appendChild(el("table", { class: "resultats-tableau classement-tableau" }, el("thead", {}, entete), el("tbody", {}, ...corps)));
  };

  dessiner();
  return zone;
}

export function libellePeriode(saison: SaisonApi): string {
  return `${saison.nom} · du ${formaterDate(saison.debut)} au ${formaterDate(saison.fin)}`;
}

// Seasons of a tournament: everyone sees them, the admin creates / edits them and sets the fixed handicaps
export function vueSaisons(
  groupe: { id: number; nom: string; estAdmin: boolean },
  saisons: Array<SaisonApi>,
  membres: Array<Joueur>,
  rafraichir: () => void
): HTMLElement {
  const zone = el("div", { class: "saisons" });

  if (saisons.length === 0) zone.appendChild(el("p", {}, "Aucune saison pour le moment : les points sont comptés sans handicap."));

  for (const saison of saisons.slice().reverse()) {
    const statut = saison.enCours ? "en cours" : saison.terminee ? "terminée" : "à venir";
    const carte = el(
      "details",
      { class: "carte-saison" },
      el(
        "summary",
        {},
        el("strong", {}, saison.nom),
        ` · ${statut} · ${formaterDate(saison.debut)} → ${formaterDate(saison.fin)} · handicap ${saison.modeHandicap}`
      )
    );
    if (saison.enCours) carte.setAttribute("open", "");
    carte.appendChild(zoneHandicaps(groupe, saison, rafraichir));
    if (groupe.estAdmin) carte.appendChild(formulaireSaison(groupe, saison, rafraichir));
    zone.appendChild(carte);
  }

  if (groupe.estAdmin) {
    zone.appendChild(el("h3", {}, "Nouvelle saison"));
    zone.appendChild(formulaireSaison(groupe, null, rafraichir));
  }
  return zone;
}

function zoneHandicaps(groupe: { id: number; estAdmin: boolean }, saison: SaisonApi, rafraichir: () => void): HTMLElement {
  const zone = el("div", { class: "handicaps" }, el("p", {}, "Chargement des handicaps…"));
  Api.requete<{ handicaps: Array<{ joueur: Joueur; valeur: number }> }>("GET", `/groupes/${groupe.id}/saisons/${saison.id}/handicaps`).then(
    ({ handicaps }) => {
      zone.innerHTML = "";
      const modifiable = groupe.estAdmin && saison.modeHandicap === "fixe";
      zone.appendChild(
        el(
          "p",
          { class: "formulaire-aide" },
          saison.modeHandicap === "fixe"
            ? "Handicaps fixes, ajoutés aux points de chaque jour. Les changer recalcule toute la saison."
            : "Handicaps flottants : recalculés chaque jour d'après les 10 derniers jours joués (entre −0,2 et +0,2). Voici ceux d'aujourd'hui."
        )
      );
      const champs = new Map<number, HTMLInputElement>();
      const lignes = handicaps.map(({ joueur, valeur }) => {
        const champ = el("input", { type: "number", step: "0.01", min: "-1", max: "1", value: String(valeur), "aria-label": `Handicap de ${joueur.pseudo}` });
        champs.set(joueur.id, champ);
        return el("tr", {}, el("td", {}, pastilleJoueur(joueur)), el("td", {}, modifiable ? champ : formaterHandicap(valeur)));
      });
      zone.appendChild(el("table", { class: "resultats-tableau" }, ...lignes));
      if (modifiable) {
        zone.appendChild(
          bouton("Enregistrer les handicaps", () => {
            const valeurs: { [id: string]: number } = {};
            champs.forEach((champ, id) => (valeurs[id] = Number(champ.value.replace(",", ".")) || 0));
            Api.requete("PUT", `/groupes/${groupe.id}/saisons/${saison.id}/handicaps`, { handicaps: valeurs }).then(
              () => {
                NotificationMessage.ajouterNotification("Handicaps enregistrés : la saison est recalculée.");
                rafraichir();
              },
              (raison) => NotificationMessage.ajouterNotification(Api.messageErreur(raison))
            );
          })
        );
      }
    },
    (raison) => (zone.textContent = Api.messageErreur(raison))
  );
  return zone;
}

function premierDuMoisProchain(): string {
  const date = new Date();
  const suivant = new Date(date.getFullYear(), date.getMonth() + 1, 1);
  return `${suivant.getFullYear()}-${String(suivant.getMonth() + 1).padStart(2, "0")}-01`;
}

// Create a season (saison = null) or edit one: the name always, the rest only before it starts
function formulaireSaison(groupe: { id: number }, saison: SaisonApi | null, rafraichir: () => void): HTMLElement {
  const verrouillee = saison !== null && saison.commencee;
  const suffixe = saison ? `-${saison.id}` : "-nouvelle";
  const nom = el("input", { type: "text", id: `saison-nom${suffixe}`, maxlength: "40", value: saison?.nom ?? "", placeholder: "Saison d'hiver" });
  const debut = el("input", { type: "date", id: `saison-debut${suffixe}`, value: saison?.debut ?? premierDuMoisProchain(), required: "" });
  const duree = el(
    "select",
    { id: `saison-duree${suffixe}` },
    ...[1, 2, 3, 4, 5, 6, 8, 12].map((mois) =>
      el("option", { value: String(mois), selected: (saison?.dureeMois ?? 4) === mois ? "" : undefined }, `${mois} mois`)
    )
  );
  const mode = el(
    "select",
    { id: `saison-mode${suffixe}` },
    el("option", { value: "fixe", selected: (saison?.modeHandicap ?? "fixe") === "fixe" ? "" : undefined }, "Handicap fixe (choisi par l'admin)"),
    el("option", { value: "flottant", selected: saison?.modeHandicap === "flottant" ? "" : undefined }, "Handicap flottant (automatique)")
  );
  if (verrouillee) [debut, duree, mode].forEach((champ) => champ.setAttribute("disabled", ""));

  const erreur = el("p", { class: "formulaire-erreur", role: "alert" });
  const formulaire = el(
    "form",
    { class: "formulaire" },
    el("label", { for: nom.id }, "Nom"),
    nom,
    el("label", { for: debut.id }, "Premier jour"),
    debut,
    el("label", { for: duree.id }, "Durée"),
    duree,
    el("label", { for: mode.id }, "Handicap"),
    mode,
    verrouillee ? el("p", { class: "formulaire-aide" }, "La saison a commencé : seul son nom peut encore changer.") : null,
    erreur,
    el(
      "div",
      { class: "formulaire-actions" },
      el("button", { type: "submit", class: "bouton" }, saison ? "Enregistrer" : "Créer la saison"),
      saison && !saison.commencee
        ? bouton(
            "Supprimer",
            () => {
              if (!window.confirm(`Supprimer la saison « ${saison.nom} » ?`)) return;
              Api.requete("DELETE", `/groupes/${groupe.id}/saisons/${saison.id}`).then(rafraichir, (raison) => (erreur.textContent = Api.messageErreur(raison)));
            },
            "bouton bouton-secondaire"
          )
        : null
    )
  );
  formulaire.addEventListener("submit", (event) => {
    event.preventDefault();
    const corps = verrouillee
      ? { nom: nom.value }
      : { nom: nom.value, debut: debut.value, dureeMois: Number(duree.value), modeHandicap: mode.value };
    const requete = saison
      ? Api.requete("PATCH", `/groupes/${groupe.id}/saisons/${saison.id}`, corps)
      : Api.requete("POST", `/groupes/${groupe.id}/saisons`, corps);
    requete.then(rafraichir, (raison) => (erreur.textContent = Api.messageErreur(raison)));
  });
  return formulaire;
}

export interface CourbeApi {
  dates: Array<string>;
  series: Array<{ joueur: Joueur; cumul: Array<number> }>;
}

// Cumulative points chart (#16), drawn in SVG: one line per player in their color, like the Google Sheet chart
export function graphiqueCumul(courbe: CourbeApi): HTMLElement {
  if (courbe.dates.length < 2) return el("p", { class: "formulaire-aide" }, "La courbe apparaîtra après quelques jours de jeu.");
  const NS = "http://www.w3.org/2000/svg";
  const largeur = 600;
  const hauteur = 260;
  const marge = { gauche: 34, droite: 10, haut: 10, bas: 24 };
  const max = Math.max(1, ...courbe.series.map((serie) => serie.cumul[serie.cumul.length - 1] ?? 0));
  const x = (index: number) => marge.gauche + (index * (largeur - marge.gauche - marge.droite)) / (courbe.dates.length - 1);
  const y = (valeur: number) => hauteur - marge.bas - (valeur * (hauteur - marge.haut - marge.bas)) / max;
  const svgEl = (balise: string, attributs: { [nom: string]: string | number }) => {
    const element = document.createElementNS(NS, balise);
    for (const nom in attributs) element.setAttribute(nom, String(attributs[nom]));
    return element;
  };

  const svg = svgEl("svg", { viewBox: `0 0 ${largeur} ${hauteur}`, class: "graphique-cumul", role: "img", "aria-label": "Points cumulés jour par jour" });
  // Horizontal guides with their values
  const pas = max <= 5 ? 1 : max <= 20 ? 5 : 10;
  for (let valeur = 0; valeur <= max; valeur += pas) {
    svg.appendChild(svgEl("line", { x1: marge.gauche, x2: largeur - marge.droite, y1: y(valeur), y2: y(valeur), class: "graphique-guide" }));
    const texte = svgEl("text", { x: marge.gauche - 6, y: y(valeur) + 4, "text-anchor": "end", class: "graphique-texte" });
    texte.textContent = String(valeur);
    svg.appendChild(texte);
  }
  // First and last dates
  [0, courbe.dates.length - 1].forEach((index) => {
    const texte = svgEl("text", { x: x(index), y: hauteur - 6, "text-anchor": index === 0 ? "start" : "end", class: "graphique-texte" });
    texte.textContent = formaterDate(courbe.dates[index]);
    svg.appendChild(texte);
  });
  for (const serie of courbe.series) {
    const points = serie.cumul.map((valeur, index) => `${x(index).toFixed(1)},${y(valeur).toFixed(1)}`).join(" ");
    svg.appendChild(svgEl("polyline", { points, fill: "none", stroke: serie.joueur.couleur, "stroke-width": 2.5, "stroke-linejoin": "round" }));
  }

  return el(
    "div",
    { class: "graphique" },
    svg as unknown as HTMLElement,
    el("div", { class: "membres" }, ...courbe.series.map((serie) => pastilleJoueur(serie.joueur)))
  );
}
