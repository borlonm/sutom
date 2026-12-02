import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

export type Bdd = Database.Database;

// Chaque entrée est une migration ; la version courante est stockée dans PRAGMA user_version.
// On ajoute toujours à la fin, on ne modifie jamais une migration déjà livrée.
const MIGRATIONS: Array<string> = [
  `
  CREATE TABLE joueurs (
    id INTEGER PRIMARY KEY,
    pseudo TEXT NOT NULL UNIQUE COLLATE NOCASE,
    hash_mot_de_passe TEXT NOT NULL,
    couleur TEXT NOT NULL,
    cree_le INTEGER NOT NULL
  );

  CREATE TABLE sessions (
    jeton TEXT PRIMARY KEY,
    joueur_id INTEGER NOT NULL REFERENCES joueurs(id) ON DELETE CASCADE,
    expire_le INTEGER NOT NULL
  );

  CREATE TABLE groupes (
    id INTEGER PRIMARY KEY,
    nom TEXT NOT NULL,
    code_invitation TEXT NOT NULL UNIQUE,
    admin_id INTEGER NOT NULL REFERENCES joueurs(id),
    cree_le INTEGER NOT NULL
  );

  CREATE TABLE membres (
    groupe_id INTEGER NOT NULL REFERENCES groupes(id) ON DELETE CASCADE,
    joueur_id INTEGER NOT NULL REFERENCES joueurs(id) ON DELETE CASCADE,
    rejoint_le INTEGER NOT NULL,
    PRIMARY KEY (groupe_id, joueur_id)
  );

  -- Mot du jour, gardé côté serveur uniquement (date = AAAA-MM-JJ dans le fuseau du jeu)
  CREATE TABLE mots_du_jour (
    date TEXT PRIMARY KEY,
    mot TEXT NOT NULL,
    source TEXT NOT NULL,
    recupere_le INTEGER NOT NULL
  );

  -- Données brutes uniquement : horodatages en millisecondes, les points se calculent à partir de là
  CREATE TABLE parties (
    id INTEGER PRIMARY KEY,
    joueur_id INTEGER NOT NULL REFERENCES joueurs(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    debut INTEGER NOT NULL,
    fin INTEGER,
    UNIQUE (joueur_id, date)
  );

  CREATE TABLE essais (
    partie_id INTEGER NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
    numero INTEGER NOT NULL,
    mot TEXT NOT NULL,
    horodatage INTEGER NOT NULL,
    PRIMARY KEY (partie_id, numero)
  );

  CREATE INDEX parties_date ON parties(date);
  `,
  // 2: seasons and fixed handicaps (#11, #13). Points are never stored: they are recalculated from the raw times.
  `
  CREATE TABLE saisons (
    id INTEGER PRIMARY KEY,
    groupe_id INTEGER NOT NULL REFERENCES groupes(id) ON DELETE CASCADE,
    nom TEXT NOT NULL,
    debut TEXT NOT NULL,
    duree_mois INTEGER NOT NULL CHECK (duree_mois BETWEEN 1 AND 24),
    mode_handicap TEXT NOT NULL CHECK (mode_handicap IN ('fixe', 'flottant')),
    cree_le INTEGER NOT NULL
  );
  CREATE INDEX saisons_groupe ON saisons(groupe_id, debut);

  CREATE TABLE handicaps (
    saison_id INTEGER NOT NULL REFERENCES saisons(id) ON DELETE CASCADE,
    joueur_id INTEGER NOT NULL REFERENCES joueurs(id) ON DELETE CASCADE,
    valeur REAL NOT NULL,
    PRIMARY KEY (saison_id, joueur_id)
  );
  `,
  // 3: password reset links created by a tournament admin (#6, #32). Only a hash of the code is stored.
  `
  CREATE TABLE reinitialisations (
    hash_code TEXT PRIMARY KEY,
    joueur_id INTEGER NOT NULL REFERENCES joueurs(id) ON DELETE CASCADE,
    cree_par INTEGER REFERENCES joueurs(id) ON DELETE SET NULL,
    expire_le INTEGER NOT NULL
  );
  `,
  // 4: practice games (#1), never counted in rankings. An official past grid found in practice counts toward completion (#34).
  `
  CREATE TABLE entrainements (
    id INTEGER PRIMARY KEY,
    joueur_id INTEGER NOT NULL REFERENCES joueurs(id) ON DELETE CASCADE,
    mot TEXT NOT NULL,
    date_grille TEXT,
    debut INTEGER NOT NULL,
    fin INTEGER,
    abandon INTEGER NOT NULL DEFAULT 0,
    nb_essais INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX entrainements_joueur ON entrainements(joueur_id, date_grille);
  `,
];

export function ouvrirBdd(chemin: string): Bdd {
  if (chemin !== ":memory:") fs.mkdirSync(path.dirname(chemin), { recursive: true });
  const bdd = new Database(chemin);
  bdd.pragma("journal_mode = WAL");
  bdd.pragma("foreign_keys = ON");
  migrer(bdd);
  return bdd;
}

function migrer(bdd: Bdd): void {
  const versionActuelle = bdd.pragma("user_version", { simple: true }) as number;
  for (let version = versionActuelle; version < MIGRATIONS.length; version++) {
    bdd.transaction(() => {
      bdd.exec(MIGRATIONS[version]);
      bdd.pragma(`user_version = ${version + 1}`);
    })();
  }
}
