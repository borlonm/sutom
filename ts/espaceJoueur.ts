import Api, { ClassementApi, EtatPartieApi, GroupeApi, Joueur, ProfilApi, ResultatsDuJourApi, SaisonApi } from "./api";
import CopieHelper from "./copieHelper";
import { bouton, el, formaterDate, formaterHandicap, formaterPoints, formaterTemps, lienDefinition, pastilleJoueur, rangTexte } from "./dom";
import NotificationMessage from "./notificationMessage";
import PanelManager from "./panelManager";
import ResultatsDisplayer from "./resultatsDisplayer";
import Session from "./session";
import { CourbeApi, graphiqueCumul, libellePeriode, tableauClassement, vueSaisons } from "./tournoiVues";

// Same palette as the server (comptes.ts)
const COULEURS_JOUEUR = ["#e91e63", "#00bcd4", "#4caf50", "#ff9800", "#9c27b0", "#3f51b5", "#795548", "#607d8b"];

// Compte, groupes, historique et profils : tout ce qui demande d'être connecté
// Profile header (#64): the player's initial on their colour, dark or light text depending on the colour
function enteteProfil(profil: { pseudo: string; couleur: string; tournois?: Array<unknown> }): HTMLElement {
  const [r, v, b] = [1, 3, 5].map((debut) => parseInt(profil.couleur.slice(debut, debut + 2), 16) / 255);
  const clair = 0.2126 * r + 0.7152 * v + 0.0722 * b > 0.45;
  const nbTournois = (profil.tournois ?? []).length;
  return el(
    "div",
    { class: "profil-entete" },
    el("span", { class: "profil-avatar", "aria-hidden": "true", style: `background-color: ${profil.couleur}; color: ${clair ? "#1f1a17" : "#ffffff"}` }, profil.pseudo.charAt(0).toUpperCase()),
    el("span", { class: "profil-nom" }, profil.pseudo, el("span", {}, nbTournois > 1 ? `Dans ${nbTournois} tournois` : nbTournois === 1 ? "Dans 1 tournoi" : "Dans aucun tournoi"))
  );
}

export default class EspaceJoueur {
  private readonly _panelManager: PanelManager;

  public constructor(panelManager: PanelManager) {
    this._panelManager = panelManager;
    const boutonCompte = document.getElementById("configuration-compte-bouton") as HTMLElement;
    boutonCompte.addEventListener("click", (event) => {
      event.preventDefault();
      this.afficherCompte();
    });
  }

  public afficherCompte(): void {
    if (Session.joueur) this.afficherMenu(Session.joueur);
    else this.afficherConnexion();
  }

  // --- Connexion / inscription ---

  // Two tabs: log in, or create an account (pseudo, color, password typed twice). Sign-up is invite-only: the code of
  // the ?rejoindre= link is sent with it, and the new player joins that tournament.
  public afficherConnexion(introduction?: string, mode: "connexion" | "inscription" = "connexion"): void {
    const codeInvitation = new URLSearchParams(window.location.search).get("rejoindre") ?? undefined;
    const onglets = el(
      "div",
      { class: "onglets", role: "tablist" },
      bouton("Se connecter", () => this.afficherConnexion(introduction, "connexion"), mode === "connexion" ? "onglet onglet-actif" : "onglet"),
      bouton("Créer un compte", () => this.afficherConnexion(introduction, "inscription"), mode === "inscription" ? "onglet onglet-actif" : "onglet")
    );
    const contenu = mode === "connexion" ? this.formulaireConnexion() : this.formulaireInscription(codeInvitation);
    this.afficherPanneau("Compte", el("div", { class: "espace-joueur" }, introduction ? el("p", {}, introduction) : null, onglets, contenu));
    (contenu.querySelector("input") as HTMLInputElement | null)?.focus();
  }

  private terminerConnexion(joueur: Joueur): void {
    Session.definir(joueur);
    // Reload to play as a logged-in player (an invite link in the address is kept)
    window.location.reload();
  }

  private formulaireConnexion(): HTMLElement {
    const pseudo = el("input", { type: "text", id: "compte-pseudo", autocomplete: "username", maxlength: "20", required: "" });
    const motDePasse = el("input", { type: "password", id: "compte-mot-de-passe", autocomplete: "current-password", required: "" });
    const erreur = el("p", { class: "formulaire-erreur", role: "alert" });
    const formulaire = el(
      "form",
      { class: "formulaire" },
      el("label", { for: "compte-pseudo" }, "Pseudo"),
      pseudo,
      el("label", { for: "compte-mot-de-passe" }, "Mot de passe"),
      motDePasse,
      erreur,
      el("div", { class: "formulaire-actions" }, el("button", { type: "submit", class: "bouton bouton-principal" }, "Se connecter")),
      el("p", { class: "formulaire-aide" }, "Mot de passe oublié ? Demandez un lien de réinitialisation à l'admin de votre tournoi.")
    );
    formulaire.addEventListener("submit", (event) => {
      event.preventDefault();
      erreur.textContent = "";
      Api.requete<{ joueur: Joueur }>("POST", "/session", { pseudo: pseudo.value, motDePasse: motDePasse.value }).then(
        (reponse) => this.terminerConnexion(reponse.joueur),
        (raison) => (erreur.textContent = Api.messageErreur(raison))
      );
    });
    return formulaire;
  }

  private formulaireInscription(codeInvitation?: string): HTMLElement {
    const pseudo = el("input", { type: "text", id: "inscription-pseudo", autocomplete: "username", minlength: "2", maxlength: "20", required: "" });
    const motDePasse = el("input", { type: "password", id: "inscription-mot-de-passe", autocomplete: "new-password", minlength: "8", required: "" });
    const confirmation = el("input", { type: "password", id: "inscription-confirmation", autocomplete: "new-password", minlength: "8", required: "" });
    const erreur = el("p", { class: "formulaire-erreur", role: "alert" });
    const invitation = el("p", { class: "formulaire-aide" });

    // Color picker: the default palette, one click
    let couleur = COULEURS_JOUEUR[Math.floor(Math.random() * COULEURS_JOUEUR.length)];
    const pastilles = COULEURS_JOUEUR.map((valeur) => {
      const choix = el("button", { type: "button", class: "choix-couleur", style: `background-color: ${valeur}`, "aria-label": `Couleur ${valeur}` });
      choix.addEventListener("click", () => {
        couleur = valeur;
        pastilles.forEach((autre) => autre.classList.toggle("choix-couleur-actif", autre === choix));
      });
      if (valeur === couleur) choix.classList.add("choix-couleur-actif");
      return choix;
    });

    if (codeInvitation) {
      invitation.textContent = "Vérification du lien d'invitation…";
      Api.requete<{ groupe: { nom: string; nbMembres: number } }>("GET", `/invitations/${encodeURIComponent(codeInvitation)}`).then(
        ({ groupe }) => (invitation.textContent = `Vous rejoindrez « ${groupe.nom} » (${groupe.nbMembres} membre${groupe.nbMembres > 1 ? "s" : ""}).`),
        () => (invitation.textContent = "Ce lien d'invitation n'est plus valable : demandez-en un nouveau.")
      );
    } else {
      invitation.textContent = "Pour créer un compte, ouvrez le lien d'invitation envoyé par un membre de votre tournoi.";
    }

    const formulaire = el(
      "form",
      { class: "formulaire" },
      invitation,
      el("label", { for: "inscription-pseudo" }, "Pseudo (2 à 20 caractères)"),
      pseudo,
      el("span", { class: "formulaire-label" }, "Couleur"),
      el("div", { class: "choix-couleurs" }, ...pastilles),
      el("label", { for: "inscription-mot-de-passe" }, "Mot de passe (8 caractères minimum)"),
      motDePasse,
      el("label", { for: "inscription-confirmation" }, "Le même, encore une fois"),
      confirmation,
      erreur,
      el("div", { class: "formulaire-actions" }, el("button", { type: "submit", class: "bouton bouton-principal" }, "Créer mon compte")),
      el("p", { class: "formulaire-aide" }, "Avec un compte, le chrono est vérifié par le serveur et vos parties comptent dans les classements de votre tournoi.")
    );
    formulaire.addEventListener("submit", (event) => {
      event.preventDefault();
      erreur.textContent = "";
      if (motDePasse.value !== confirmation.value) {
        erreur.textContent = "Les deux mots de passe ne sont pas identiques.";
        return;
      }
      Api.requete<{ joueur: Joueur }>("POST", "/comptes", { pseudo: pseudo.value, motDePasse: motDePasse.value, couleur, codeInvitation }).then(
        (reponse) => this.terminerConnexion(reponse.joueur),
        (raison) => (erreur.textContent = Api.messageErreur(raison))
      );
    });
    return formulaire;
  }

  private afficherMenu(joueur: Joueur): void {
    this.afficherPanneau(
      "Compte",
      el(
        "div",
        { class: "espace-joueur" },
        el("p", {}, "Connecté en tant que ", pastilleJoueur(joueur)),
        el(
          "div",
          { class: "formulaire-actions" },
          bouton("Mon profil", () => this.afficherProfil(joueur.id)),
          bouton("Mes tournois", () => this.afficherGroupes()),
          bouton("Supprimer mon compte", () => this.afficherSuppressionCompte(), "bouton bouton-secondaire"),
          bouton(
            "Se déconnecter",
            () =>
              Api.requete("DELETE", "/session").then(
                () => window.location.reload(),
                (raison) => NotificationMessage.ajouterNotification(Api.messageErreur(raison))
              ),
            "bouton bouton-secondaire"
          )
        )
      )
    );
  }

  // --- Groupes ---

  public afficherGroupes(): void {
    this.chargement("Mes tournois");
    Api.requete<{ groupes: Array<GroupeApi> }>("GET", "/groupes")
      .then((reponse) => Promise.all(reponse.groupes.map((groupe) => Api.requete<{ groupe: GroupeApi }>("GET", `/groupes/${groupe.id}`))))
      .then(
        (details) => {
          const nom = el("input", { type: "text", id: "groupe-nom", maxlength: "40", required: "", placeholder: "Les maîtres du Sutom" });
          const erreur = el("p", { class: "formulaire-erreur", role: "alert" });
          const creation = el(
            "form",
            { class: "formulaire" },
            el("h3", {}, "Créer un tournoi entre amis"),
            el("label", { for: "groupe-nom" }, "Nom du tournoi"),
            nom,
            erreur,
            el("div", { class: "formulaire-actions" }, el("button", { type: "submit", class: "bouton" }, "Créer"))
          );
          creation.addEventListener("submit", (event) => {
            event.preventDefault();
            Api.requete("POST", "/groupes", { nom: nom.value }).then(
              () => this.afficherGroupes(),
              (raison) => (erreur.textContent = Api.messageErreur(raison))
            );
          });

          this.afficherPanneau(
            "Mes tournois",
            el(
              "div",
              { class: "espace-joueur" },
              this.retour("← Mon compte", () => this.afficherCompte()),
              details.length === 0 ? el("p", {}, "Vous ne faites partie d'aucun tournoi : créez-en un, ou demandez un lien d'invitation.") : null,
              ...details.map((detail) => this.carteGroupe(detail.groupe)),
              creation
            )
          );
        },
        (raison) => this.erreur("Mes tournois", raison)
      );
  }

  private carteGroupe(groupe: GroupeApi): HTMLElement {
    const lien = EspaceJoueur.lienInvitation(groupe.codeInvitation);
    const boutonCopie = el("button", { type: "button", class: "bouton bouton-secondaire" }, "Copier");
    CopieHelper.attacheBoutonCopieLien(boutonCopie, lien, "Lien d'invitation copié.");

    return el(
      "section",
      { class: "carte-groupe" },
      el("h3", {}, groupe.nom, groupe.estAdmin ? el("span", { class: "badge" }, "admin") : null),
      el(
        "div",
        { class: "membres" },
        ...(groupe.membres ?? []).map((membre) => {
          const pastille = pastilleJoueur(membre);
          pastille.classList.add("pastille-cliquable");
          pastille.addEventListener("click", () => this.afficherProfil(membre.id));
          return pastille;
        })
      ),
      el("div", { class: "invitation" }, el("input", { type: "text", readonly: "", value: lien, "aria-label": "Lien d'invitation" }), boutonCopie),
      el(
        "div",
        { class: "formulaire-actions" },
        bouton("Classement", () => this.afficherClassement(groupe, "courante")),
        bouton("Résultats du jour", () => this.afficherResultatsDuJour(groupe)),
        bouton(groupe.estAdmin ? "Saisons et handicaps" : "Saisons", () => this.afficherSaisons(groupe), "bouton bouton-secondaire"),
        bouton(groupe.estAdmin ? "Gérer les membres" : "Membres", () => this.afficherMembres(groupe), "bouton bouton-secondaire"),
        bouton("Historique", () => this.afficherHistorique(groupe, "date")),
        groupe.estAdmin
          ? bouton(
              "Nouveau lien",
              () => {
                if (!window.confirm("L'ancien lien d'invitation ne marchera plus. Continuer ?")) return;
                Api.requete("POST", `/groupes/${groupe.id}/invitation`).then(
                  () => this.afficherGroupes(),
                  (raison) => NotificationMessage.ajouterNotification(Api.messageErreur(raison))
                );
              },
              "bouton bouton-secondaire"
            )
          : null
      )
    );
  }

  public static lienInvitation(code: string): string {
    return `${window.location.origin}${window.location.pathname}?rejoindre=${encodeURIComponent(code)}`;
  }

  public afficherResultatsDuJour(groupe: { id: number; nom: string }): void {
    this.chargement(groupe.nom);
    Api.requete<ResultatsDuJourApi>("GET", `/groupes/${groupe.id}/resultats/aujourdhui`).then(
      (resultats) =>
        this.afficherPanneau(
          groupe.nom,
          el(
            "div",
            { class: "espace-joueur" },
            this.retour("← Mes tournois", () => this.afficherGroupes()),
            el("h3", {}, "Résultats du jour"),
            ResultatsDisplayer.genererEntete(resultats),
            ResultatsDisplayer.genererTableau(resultats, (id) => this.afficherProfil(id))
          )
        ),
      (raison) => this.erreur(groupe.nom, raison, () => this.afficherGroupes())
    );
  }

  // --- Classement et saisons (#15, #11, #13) ---

  public afficherClassement(groupe: { id: number; nom: string; estAdmin?: boolean }, periode: string): void {
    this.chargement(groupe.nom);
    Api.requete<ClassementApi>("GET", `/groupes/${groupe.id}/classement?periode=${encodeURIComponent(periode)}`).then(
      (classement) => {
        const choix = el(
          "select",
          { "aria-label": "Période du classement" },
          el("option", { value: "courante", selected: periode === "courante" ? "" : undefined }, "Saison en cours"),
          ...classement.saisons
            .slice()
            .reverse()
            .map((saison) => el("option", { value: String(saison.id), selected: periode === String(saison.id) ? "" : undefined }, saison.nom)),
          el("option", { value: "tout", selected: periode === "tout" ? "" : undefined }, "Depuis le début")
        );
        choix.addEventListener("change", () => this.afficherClassement(groupe, choix.value));

        // Several tournaments (#64): switch to another one's ranking from here
        const choixTournoi = el("div", { class: "choix-tournoi" });
        Api.requete<{ groupes: Array<GroupeApi> }>("GET", "/groupes").then(
          ({ groupes }) => {
            if (groupes.length < 2) return;
            const liste = el(
              "select",
              { id: "classement-tournoi" },
              ...groupes.map((autre) => el("option", { value: String(autre.id), selected: autre.id === groupe.id ? "" : undefined }, autre.nom))
            );
            liste.addEventListener("change", () => {
              const autre = groupes.find((candidat) => String(candidat.id) === liste.value);
              if (autre) this.afficherClassement({ id: autre.id, nom: autre.nom, estAdmin: autre.estAdmin }, "courante");
            });
            choixTournoi.append(el("label", { for: "classement-tournoi" }, "Tournoi"), liste);
          },
          () => undefined
        );

        const zoneCourbe = el("div", { class: "zone-courbe" });
        const titre =
          classement.periode.type === "tout"
            ? "Depuis le début du tournoi"
            : classement.periode.saison
            ? libellePeriode(classement.periode.saison)
            : "Pas de saison en cours";

        this.afficherPanneau(
          groupe.nom,
          el(
            "div",
            { class: "espace-joueur" },
            this.retour("← Mes tournois", () => this.afficherGroupes()),
            el("h3", {}, "Classement"),
            choixTournoi,
            choix,
            el("p", { class: "formulaire-aide" }, titre),
            classement.periode.type === "courante" && !classement.periode.saison
              ? el("p", {}, groupe.estAdmin ? "Créez une saison pour lancer le classement." : "L'admin n'a pas encore créé de saison.")
              : tableauClassement(classement, (id) => this.afficherProfil(id)),
            el("p", { class: "formulaire-aide" }, "Cliquez sur une colonne pour trier. Aujourd'hui ne compte qu'une fois votre mot trouvé."),
            zoneCourbe
          )
        );
        if (classement.periode.saison) {
          Api.requete<CourbeApi>("GET", `/groupes/${groupe.id}/courbe?periode=${classement.periode.saison.id}`).then(
            (courbe) => zoneCourbe.appendChild(el("div", {}, el("h3", {}, "Points cumulés"), graphiqueCumul(courbe))),
            () => undefined
          );
        }
      },
      (raison) => this.erreur(groupe.nom, raison, () => this.afficherGroupes())
    );
  }

  public afficherSaisons(groupe: { id: number; nom: string; estAdmin: boolean }): void {
    this.chargement(groupe.nom);
    Promise.all([
      Api.requete<{ saisons: Array<SaisonApi> }>("GET", `/groupes/${groupe.id}/saisons`),
      Api.requete<{ groupe: GroupeApi }>("GET", `/groupes/${groupe.id}`),
    ]).then(
      ([{ saisons }, { groupe: detail }]) =>
        this.afficherPanneau(
          groupe.nom,
          el(
            "div",
            { class: "espace-joueur" },
            this.retour("← Mes tournois", () => this.afficherGroupes()),
            el("h3", {}, "Saisons"),
            vueSaisons(groupe, saisons, detail.membres ?? [], () => this.afficherSaisons(groupe))
          )
        ),
      (raison) => this.erreur(groupe.nom, raison, () => this.afficherGroupes())
    );
  }

  // --- Membres et outils de l'admin (#32, #6) ---

  public afficherMembres(groupe: GroupeApi): void {
    this.chargement(groupe.nom);
    Api.requete<{ groupe: GroupeApi }>("GET", `/groupes/${groupe.id}`).then(
      ({ groupe: detail }) => {
        const moi = Session.joueur;
        const zoneLien = el("div", { class: "zone-lien-reinitialisation" });
        const action = (texte: string, confirmation: string | null, requete: () => Promise<unknown>, ensuite: () => void) =>
          bouton(
            texte,
            () => {
              if (confirmation && !window.confirm(confirmation)) return;
              requete().then(ensuite, (raison) => NotificationMessage.ajouterNotification(Api.messageErreur(raison)));
            },
            "bouton bouton-secondaire bouton-petit"
          );

        // The reset link is shown once, to copy and send to the player by hand
        const afficherLien = (membre: Joueur, code: string) => {
          const lien = `${window.location.origin}${window.location.pathname}?reinitialiser=${encodeURIComponent(code)}`;
          const copie = el("button", { type: "button", class: "bouton bouton-secondaire" }, "Copier");
          CopieHelper.attacheBoutonCopieLien(copie, lien, "Lien copié.");
          zoneLien.innerHTML = "";
          zoneLien.appendChild(
            el(
              "div",
              { class: "carte-groupe" },
              el("p", {}, "Lien pour que ", el("strong", {}, membre.pseudo), " choisisse un nouveau mot de passe. Il ne marche qu'une fois, pendant 24 heures : envoyez-le-lui en privé."),
              el("div", { class: "invitation" }, el("input", { type: "text", readonly: "", value: lien, "aria-label": "Lien de réinitialisation" }), copie)
            )
          );
        };

        const lignes = (detail.membres ?? []).map((membre) => {
          const estMoi = moi !== null && membre.id === moi.id;
          const actions =
            detail.estAdmin && !estMoi
              ? [
                  action(
                    "Lien mot de passe",
                    null,
                    () =>
                      Api.requete<{ code: string }>("POST", `/groupes/${groupe.id}/membres/${membre.id}/reinitialisation`).then(({ code }) =>
                        afficherLien(membre, code)
                      ),
                    () => undefined
                  ),
                  action(
                    "Nommer admin",
                    `${membre.pseudo} deviendra l'admin de « ${groupe.nom} » et vous ne le serez plus. Continuer ?`,
                    () => Api.requete("POST", `/groupes/${groupe.id}/admin`, { joueurId: membre.id }),
                    () => this.afficherGroupes()
                  ),
                  action(
                    "Retirer",
                    `Retirer ${membre.pseudo} du tournoi ? Ses parties restent, mais il n'apparaîtra plus dans les classements.`,
                    () => Api.requete("DELETE", `/groupes/${groupe.id}/membres/${membre.id}`),
                    () => this.afficherMembres(groupe)
                  ),
                ]
              : [];
          return el(
            "tr",
            {},
            el("td", {}, pastilleJoueur(membre), membre.id === detail.adminId ? el("span", { class: "badge" }, "admin") : null),
            el("td", { class: "actions-membre" }, ...actions)
          );
        });

        this.afficherPanneau(
          groupe.nom,
          el(
            "div",
            { class: "espace-joueur" },
            this.retour("← Mes tournois", () => this.afficherGroupes()),
            el("h3", {}, "Membres"),
            el("table", { class: "resultats-tableau" }, ...lignes),
            zoneLien,
            detail.estAdmin
              ? el("p", { class: "formulaire-aide" }, "Un membre a oublié son mot de passe ? Créez-lui un lien et envoyez-le-lui : c'est le seul moyen de le réinitialiser.")
              : el(
                  "div",
                  { class: "formulaire-actions" },
                  action(
                    "Quitter le tournoi",
                    `Quitter « ${groupe.nom} » ? Il faudra un nouveau lien d'invitation pour revenir.`,
                    () => Api.requete("DELETE", `/groupes/${groupe.id}/membres/moi`),
                    () => this.afficherGroupes()
                  )
                )
          )
        );
      },
      (raison) => this.erreur(groupe.nom, raison, () => this.afficherGroupes())
    );
  }

  private afficherSuppressionCompte(): void {
    const motDePasse = el("input", { type: "password", id: "suppression-mot-de-passe", autocomplete: "current-password", required: "" });
    const erreur = el("p", { class: "formulaire-erreur", role: "alert" });
    const formulaire = el(
      "form",
      { class: "formulaire" },
      this.retour("← Mon compte", () => this.afficherCompte()),
      el("p", {}, "Votre compte, vos parties et vos résultats seront supprimés définitivement. Un tournoi dont vous êtes le seul membre est supprimé avec."),
      el("label", { for: "suppression-mot-de-passe" }, "Mot de passe, pour confirmer"),
      motDePasse,
      erreur,
      el("div", { class: "formulaire-actions" }, el("button", { type: "submit", class: "bouton bouton-danger" }, "Supprimer définitivement"))
    );
    formulaire.addEventListener("submit", (event) => {
      event.preventDefault();
      Api.requete("DELETE", "/moi", { motDePasse: motDePasse.value }).then(
        () => {
          Session.definir(null);
          window.location.reload();
        },
        (raison) => (erreur.textContent = Api.messageErreur(raison))
      );
    });
    this.afficherPanneau("Supprimer mon compte", formulaire);
    motDePasse.focus();
  }

  // --- Lien de réinitialisation (?reinitialiser=<code>), créé par l'admin d'un tournoi ---

  // Renvoie vrai si le panneau de réinitialisation a été affiché
  public traiterReinitialisation(): boolean {
    const code = new URLSearchParams(window.location.search).get("reinitialiser");
    if (!code) return false;
    const oublier = () => window.history.replaceState(null, "", window.location.pathname + window.location.hash);

    Api.requete<{ pseudo: string }>("GET", `/reinitialisations/${encodeURIComponent(code)}`).then(
      ({ pseudo }) => {
        const motDePasse = el("input", { type: "password", id: "reinit-mot-de-passe", autocomplete: "new-password", minlength: "8", required: "" });
        const confirmation = el("input", { type: "password", id: "reinit-confirmation", autocomplete: "new-password", minlength: "8", required: "" });
        const erreur = el("p", { class: "formulaire-erreur", role: "alert" });
        const formulaire = el(
          "form",
          { class: "formulaire" },
          el("p", {}, "Choisissez un nouveau mot de passe pour ", el("strong", {}, pseudo), "."),
          el("label", { for: "reinit-mot-de-passe" }, "Nouveau mot de passe (8 caractères minimum)"),
          motDePasse,
          el("label", { for: "reinit-confirmation" }, "Le même, encore une fois"),
          confirmation,
          erreur,
          el("div", { class: "formulaire-actions" }, el("button", { type: "submit", class: "bouton" }, "Enregistrer et me connecter"))
        );
        formulaire.addEventListener("submit", (event) => {
          event.preventDefault();
          if (motDePasse.value !== confirmation.value) {
            erreur.textContent = "Les deux mots de passe ne sont pas identiques.";
            return;
          }
          Api.requete<{ joueur: Joueur }>("POST", `/reinitialisations/${encodeURIComponent(code)}`, { motDePasse: motDePasse.value }).then(
            ({ joueur }) => {
              Session.definir(joueur);
              oublier();
              window.location.reload();
            },
            (raison) => (erreur.textContent = Api.messageErreur(raison))
          );
        });
        this.afficherPanneau("Nouveau mot de passe", formulaire);
        motDePasse.focus();
      },
      (raison) => {
        oublier();
        NotificationMessage.ajouterNotification(Api.messageErreur(raison));
      }
    );
    return true;
  }

  // --- Historique des mots ---

  private afficherHistorique(groupe: GroupeApi, tri: "date" | "difficulte"): void {
    this.chargement(groupe.nom);
    Api.requete<{ historique: Array<ResultatsDuJourApi> }>("GET", `/groupes/${groupe.id}/historique?tri=${tri}&limite=100`).then(
      (reponse) => {
        const choixTri = el(
          "div",
          { class: "choix-tri" },
          bouton("Par date", () => this.afficherHistorique(groupe, "date"), tri === "date" ? "bouton" : "bouton bouton-secondaire"),
          bouton("Les plus durs", () => this.afficherHistorique(groupe, "difficulte"), tri === "difficulte" ? "bouton" : "bouton bouton-secondaire")
        );

        const jours = reponse.historique.map((jour) => {
          const gagnants = jour.joueurs.filter((joueur) => jour.gagnants.indexOf(joueur.id) !== -1);
          const grilleZone = el("div", { class: "historique-grille" });
          const details = el(
            "details",
            { class: "historique-jour" },
            el(
              "summary",
              {},
              el("span", { class: "historique-date" }, formaterDate(jour.date)),
              " ",
              el("strong", {}, jour.mot),
              el(
                "span",
                { class: "historique-resume" },
                gagnants.length > 0 ? " · 👑 " : " · personne n'a trouvé",
                ...gagnants.map((gagnant) => pastilleJoueur(gagnant)),
                gagnants.length > 0 ? ` ${formaterTemps(jour.stats.tempsMin)}` : ""
              )
            ),
            ResultatsDisplayer.genererEntete(jour),
            ResultatsDisplayer.genererTableau(jour, (id) => this.afficherProfil(id)),
            bouton("Revoir ma grille", () => this.afficherMaGrille(jour.date, grilleZone), "bouton bouton-secondaire"),
            grilleZone
          );
          return details;
        });

        this.afficherPanneau(
          groupe.nom,
          el(
            "div",
            { class: "espace-joueur" },
            this.retour("← Mes tournois", () => this.afficherGroupes()),
            el("h3", {}, "Historique des mots"),
            choixTri,
            jours.length === 0 ? el("p", {}, "Aucune grille terminée pour le moment.") : null,
            ...jours
          )
        );
      },
      (raison) => this.erreur(groupe.nom, raison, () => this.afficherGroupes())
    );
  }

  private afficherMaGrille(date: string, zone: HTMLElement): void {
    Api.requete<EtatPartieApi>("GET", `/parties/${date}`).then(
      (etat) => {
        zone.innerHTML = "";
        if (!etat.partie || etat.partie.essais.length === 0) {
          zone.appendChild(el("p", {}, "Vous n'avez pas joué cette grille."));
          return;
        }
        const lignes = etat.partie.essais.map((essai) =>
          el("tr", {}, ...essai.resultats.map((resultat) => el("td", { class: `resultat ${resultat.statut}` }, resultat.lettre)))
        );
        zone.appendChild(el("div", { class: "grille mini-grille" }, el("table", {}, ...lignes)));
      },
      (raison) => NotificationMessage.ajouterNotification(Api.messageErreur(raison))
    );
  }

  // --- Profils ---

  public afficherProfil(joueurId: number): void {
    this.chargement("Profil");
    Api.requete<{ profil: ProfilApi }>("GET", `/joueurs/${joueurId}`).then(
      ({ profil }) => {
        const estMoi = Session.joueur !== null && Session.joueur.id === profil.id;
        const { stats } = profil;
        const caseStat = (valeur: string, libelle: string) =>
          el("div", { class: "stats-numerique-case" }, el("div", { class: "stats-numerique-case-valeur" }, valeur), el("div", { class: "stats-numerique-case-libelle" }, libelle));

        this.afficherPanneau(
          estMoi ? "Mon profil" : "Profil",
          el(
            "div",
            { class: "espace-joueur" },
            this.retour(estMoi ? "← Mon compte" : "← Mes tournois", () => (estMoi ? this.afficherCompte() : this.afficherGroupes())),
            enteteProfil(profil),
            estMoi ? this.formulaireProfil(profil) : null,
            el(
              "div",
              { class: "stats-numeriques-area" },
              caseStat(String(stats.nbTrouvees), "Mots trouvés"),
              caseStat(formaterTemps(stats.tempsMoyen), "Temps moyen"),
              caseStat(formaterTemps(stats.tempsMedian), "Temps médian"),
              caseStat(formaterTemps(stats.meilleurTemps), "Meilleur temps"),
              caseStat(stats.nbEssaisMoyen === null ? "—" : stats.nbEssaisMoyen.toLocaleString("fr-FR", { maximumFractionDigits: 1 }), "Essais en moyenne")
            ),
            (profil.tournois ?? []).length > 0 ? el("h3", {}, "Tournois") : null,
            (profil.tournois ?? []).length > 0
              ? el(
                  "ul",
                  { class: "profil-tournois" },
                  ...(profil.tournois ?? []).map((tournoi) =>
                    el(
                      "li",
                      {},
                      el(
                        "span",
                        { class: "profil-tournoi-ligne" },
                        el("strong", {}, tournoi.nom),
                        tournoi.saison ? el("span", { class: "chiffre" }, `${rangTexte(tournoi.rang)} / ${tournoi.nbJoueurs}`) : null
                      ),
                      el(
                        "span",
                        { class: "profil-tournoi-detail" },
                        tournoi.saison
                          ? `${tournoi.saison.nom} · ${formaterPoints(tournoi.points)} pt · ${tournoi.miss ?? 0} MISS · handicap ${formaterHandicap(tournoi.handicap)}`
                          : "Pas de saison en cours"
                      )
                    )
                  )
                )
              : null,
            (profil.trophees ?? []).length > 0 ? el("h3", {}, "Trophées") : null,
            (profil.trophees ?? []).length > 0
              ? el("ul", { class: "liste-victoires" }, ...(profil.trophees ?? []).map((trophee) => el("li", {}, `🏆 ${trophee.saison} · ${trophee.nom}`)))
              : null,
            profil.victoires.length > 0 ? el("h3", {}, "Victoires") : null,
            profil.victoires.length > 0
              ? el("ul", { class: "liste-victoires" }, ...profil.victoires.map((victoire) => el("li", {}, `${victoire.nom} : ${victoire.nb} 👑`)))
              : null,
            el("h3", {}, "Historique"),
            profil.historique.length === 0
              ? el("p", {}, "Aucune partie pour le moment.")
              : el(
                  "div",
                  { class: "tableau-defilant" },
                  el(
                  "table",
                  { class: "resultats-tableau historique-perso" },
                  ...profil.historique.map((partie) =>
                    el(
                      "tr",
                      {},
                      el("td", {}, formaterDate(partie.date)),
                      el("td", {}, partie.mot ? el("span", {}, partie.mot, " (", lienDefinition(partie.mot), ")") : "—"),
                      el("td", {}, partie.trouve ? formaterTemps(partie.temps) : partie.mot ? "non trouvé" : "en cours"),
                      el("td", { class: "resultats-essais" }, `${partie.nbEssais} essai${partie.nbEssais > 1 ? "s" : ""}`)
                    )
                  )
                  )
                )
          )
        );
      },
      (raison) => this.erreur("Profil", raison, () => this.afficherCompte())
    );
  }

  private formulaireProfil(profil: ProfilApi): HTMLElement {
    const pseudo = el("input", { type: "text", id: "profil-pseudo", maxlength: "20", required: "", value: profil.pseudo });
    const couleur = el("input", { type: "color", id: "profil-couleur", value: profil.couleur });
    const erreur = el("p", { class: "formulaire-erreur", role: "alert" });
    const formulaire = el(
      "form",
      { class: "formulaire formulaire-ligne" },
      el("label", { for: "profil-pseudo" }, "Pseudo"),
      pseudo,
      el("label", { for: "profil-couleur" }, "Couleur"),
      couleur,
      el("button", { type: "submit", class: "bouton" }, "Enregistrer"),
      erreur
    );
    formulaire.addEventListener("submit", (event) => {
      event.preventDefault();
      Api.requete<{ joueur: Joueur }>("PATCH", "/moi", { pseudo: pseudo.value, couleur: couleur.value }).then(
        (reponse) => {
          Session.definir(reponse.joueur);
          this.afficherProfil(reponse.joueur.id);
        },
        (raison) => (erreur.textContent = Api.messageErreur(raison))
      );
    });
    return formulaire;
  }

  // --- Lien d'invitation (?rejoindre=<code>) ---

  // Renvoie vrai si un panneau d'invitation a été affiché
  public traiterInvitation(): boolean {
    const code = new URLSearchParams(window.location.search).get("rejoindre");
    if (!code) return false;

    Api.requete<{ groupe: { id: number; nom: string; nbMembres: number }; dejaMembre: boolean }>("GET", `/invitations/${encodeURIComponent(code)}`).then(
      ({ groupe, dejaMembre }) => {
        if (!Session.joueur) {
          this.afficherConnexion(`Connectez-vous ou créez un compte pour rejoindre « ${groupe.nom} ».`, "inscription");
          return;
        }
        if (dejaMembre) {
          EspaceJoueur.oublierInvitation();
          NotificationMessage.ajouterNotification(`Vous faites déjà partie de « ${EspaceJoueur.echapper(groupe.nom)} ».`);
          return;
        }
        this.afficherPanneau(
          "Invitation",
          el(
            "div",
            { class: "espace-joueur" },
            el("p", {}, "Vous êtes invité à rejoindre ", el("strong", {}, groupe.nom), ` (${groupe.nbMembres} membre${groupe.nbMembres > 1 ? "s" : ""}).`),
            el(
              "div",
              { class: "formulaire-actions" },
              bouton("Rejoindre", () =>
                Api.requete("POST", `/invitations/${encodeURIComponent(code)}`).then(
                  () => {
                    EspaceJoueur.oublierInvitation();
                    this.afficherGroupes();
                  },
                  (raison) => NotificationMessage.ajouterNotification(Api.messageErreur(raison))
                )
              ),
              bouton(
                "Non merci",
                () => {
                  EspaceJoueur.oublierInvitation();
                  this._panelManager.cacherPanel();
                },
                "bouton bouton-secondaire"
              )
            )
          )
        );
      },
      (raison) => {
        EspaceJoueur.oublierInvitation();
        NotificationMessage.ajouterNotification(Api.messageErreur(raison));
      }
    );
    return true;
  }

  private static oublierInvitation(): void {
    window.history.replaceState(null, "", window.location.pathname + window.location.hash);
  }

  // NotificationMessage passe par innerHTML : on échappe le nom du groupe
  private static echapper(texte: string): string {
    const div = document.createElement("div");
    div.textContent = texte;
    return div.innerHTML;
  }

  // --- Outils d'affichage ---

  private afficherPanneau(titre: string, contenu: HTMLElement): void {
    this._panelManager.setContenuHtmlElement(titre, contenu);
    this._panelManager.setClasses(["espace-joueur-panel"]);
    this._panelManager.afficherPanel();
  }

  private chargement(titre: string): void {
    this.afficherPanneau(titre, el("p", {}, "Chargement…"));
  }

  private erreur(titre: string, raison: unknown, retour?: () => void): void {
    this.afficherPanneau(
      titre,
      el("div", { class: "espace-joueur" }, retour ? this.retour("← Retour", retour) : null, el("p", { class: "formulaire-erreur" }, Api.messageErreur(raison)))
    );
  }

  private retour(texte: string, action: () => void): HTMLElement {
    return bouton(texte, action, "bouton-lien");
  }
}
