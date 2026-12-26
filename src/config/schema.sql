-- MATAMANI — Schéma PostgreSQL
-- Appliqué par npm run db:init et au démarrage du serveur : peut être relancé sans erreur.
-- Horodatages en UTC (TIMESTAMP sans fuseau, session en UTC).
-- Les listes de valeurs (statuts, rôles...) sont des VARCHAR contrôlés par CHECK.

-- updated_at mis à jour automatiquement (équivalent de ON UPDATE CURRENT_TIMESTAMP)
CREATE OR REPLACE FUNCTION maj_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = LOCALTIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS entreprises_livraison (
  id         SERIAL PRIMARY KEY,
  nom        VARCHAR(150) NOT NULL,
  telephone  VARCHAR(20)  NOT NULL,
  email      VARCHAR(150) NULL,
  adresse    VARCHAR(255) NULL,
  statut     VARCHAR(10)  NOT NULL DEFAULT 'actif' CHECK (statut IN ('actif','suspendu')),
  created_at TIMESTAMP DEFAULT LOCALTIMESTAMP,
  updated_at TIMESTAMP DEFAULT LOCALTIMESTAMP,
  CONSTRAINT uq_entreprises_nom UNIQUE (nom)
);

CREATE TABLE IF NOT EXISTS utilisateurs (
  id                  SERIAL PRIMARY KEY,
  role                VARCHAR(12)  NOT NULL CHECK (role IN ('admin','restaurant','client','livreur','serveur','personnel')),
  nom                 VARCHAR(100) NOT NULL,
  nom_utilisateur     VARCHAR(50)  NOT NULL,
  email               VARCHAR(150) NULL,
  telephone           VARCHAR(20)  NOT NULL,
  mot_de_passe        VARCHAR(255) NOT NULL,
  avatar              VARCHAR(255),
  statut              VARCHAR(12)  DEFAULT 'actif' CHECK (statut IN ('actif','en_attente','suspendu')),
  restaurant_id       INT NULL,
  entreprise_id       INT NULL REFERENCES entreprises_livraison(id) ON DELETE SET NULL,
  mdp_provisoire      SMALLINT NOT NULL DEFAULT 0,
  telephone_verifie   SMALLINT NOT NULL DEFAULT 0,
  token_version       INT NOT NULL DEFAULT 0,
  tentatives_echouees INT NOT NULL DEFAULT 0,
  verrouille_jusqu    TIMESTAMP NULL,
  derniere_connexion  TIMESTAMP NULL,
  created_at          TIMESTAMP DEFAULT LOCALTIMESTAMP,
  updated_at          TIMESTAMP DEFAULT LOCALTIMESTAMP,
  CONSTRAINT uq_utilisateurs_login UNIQUE (nom_utilisateur),
  CONSTRAINT uq_utilisateurs_email UNIQUE (email)
);
CREATE INDEX IF NOT EXISTS idx_utilisateurs_tel ON utilisateurs (telephone);
CREATE INDEX IF NOT EXISTS idx_utilisateurs_resto ON utilisateurs (restaurant_id, role);
CREATE INDEX IF NOT EXISTS idx_utilisateurs_entreprise ON utilisateurs (entreprise_id, role);

CREATE TABLE IF NOT EXISTS restaurants (
  id              SERIAL PRIMARY KEY,
  proprietaire_id INT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  nom             VARCHAR(150) NOT NULL,
  description     TEXT,
  adresse         VARCHAR(255),
  telephone       VARCHAR(20),
  email           VARCHAR(150),
  logo            VARCHAR(255),
  latitude        NUMERIC(10,7) NULL,
  longitude       NUMERIC(10,7) NULL,
  statut          VARCHAR(12) DEFAULT 'en_attente' CHECK (statut IN ('actif','en_attente','suspendu')),
  abonnement      VARCHAR(10) DEFAULT 'standard' CHECK (abonnement IN ('standard','premium')),
  abonnement_fin  DATE,
  note_moyenne    NUMERIC(3,2) DEFAULT 0,
  created_at      TIMESTAMP DEFAULT LOCALTIMESTAMP,
  updated_at      TIMESTAMP DEFAULT LOCALTIMESTAMP
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_utilisateur_resto') THEN
    ALTER TABLE utilisateurs ADD CONSTRAINT fk_utilisateur_resto FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS menus (
  id                  SERIAL PRIMARY KEY,
  restaurant_id       INT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  nom                 VARCHAR(150) NOT NULL,
  description         TEXT,
  categorie           VARCHAR(20) NOT NULL CHECK (categorie IN ('Plats','Entrées','Boissons','Desserts','Accompagnements','Snacks','Pizza')),
  prix                INT NOT NULL,
  image               VARCHAR(255),
  statut              VARCHAR(10) DEFAULT 'actif' CHECK (statut IN ('actif','inactif')),
  raison_indisponible VARCHAR(100) DEFAULT NULL,
  created_at          TIMESTAMP DEFAULT LOCALTIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_menus_restaurant ON menus (restaurant_id);

CREATE TABLE IF NOT EXISTS tables_restaurant (
  id            SERIAL PRIMARY KEY,
  restaurant_id INT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  numero        VARCHAR(50) NOT NULL,
  capacite      INT NOT NULL DEFAULT 2,
  statut        VARCHAR(10) DEFAULT 'libre' CHECK (statut IN ('libre','occupee','reservee')),
  created_at    TIMESTAMP DEFAULT LOCALTIMESTAMP
);

CREATE TABLE IF NOT EXISTS promotions (
  id                  SERIAL PRIMARY KEY,
  restaurant_id       INT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  titre               VARCHAR(200) NOT NULL,
  description         TEXT,
  type                VARCHAR(15) NOT NULL CHECK (type IN ('pourcentage','montant_fixe','gratuit','code_promo')),
  valeur              NUMERIC(10,2) NOT NULL,
  code_promo          VARCHAR(50),
  menu_id             INT NULL REFERENCES menus(id) ON DELETE SET NULL,
  commande_min        INT DEFAULT 0,
  date_debut          DATE NOT NULL,
  date_fin            DATE NOT NULL,
  statut              VARCHAR(10) DEFAULT 'active' CHECK (statut IN ('active','inactive','expiree')),
  nb_utilisations     INT DEFAULT 0,
  limite_utilisations INT DEFAULT NULL,
  created_at          TIMESTAMP DEFAULT LOCALTIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_promotions_restaurant ON promotions (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_promotions_code ON promotions (code_promo);

CREATE TABLE IF NOT EXISTS commandes (
  id                  SERIAL PRIMARY KEY,
  restaurant_id       INT NOT NULL REFERENCES restaurants(id),
  client_id           INT NOT NULL REFERENCES utilisateurs(id),
  livreur_id          INT NULL REFERENCES utilisateurs(id) ON DELETE SET NULL,
  serveur_id          INT NULL REFERENCES utilisateurs(id) ON DELETE SET NULL,
  type                VARCHAR(12) NOT NULL CHECK (type IN ('livraison','a_emporter','sur_place')),
  table_id            INT NULL REFERENCES tables_restaurant(id) ON DELETE SET NULL,
  adresse             TEXT,
  latitude            NUMERIC(10,7) NULL,
  longitude           NUMERIC(10,7) NULL,
  livreur_latitude    NUMERIC(10,7) NULL,
  livreur_longitude   NUMERIC(10,7) NULL,
  livreur_position_at TIMESTAMP NULL,
  montant_total       INT NOT NULL,
  frais_livraison     INT DEFAULT 0,
  reduction           INT DEFAULT 0,
  promo_id            INT NULL REFERENCES promotions(id) ON DELETE SET NULL,
  statut              VARCHAR(15) DEFAULT 'en_preparation' CHECK (statut IN ('en_preparation','confirmee','prete','en_route','servie','livree','annulee')),
  mode_paiement       VARCHAR(15) DEFAULT 'especes' CHECK (mode_paiement IN ('especes','mobile_money','carte')),
  note_client         TEXT,
  envoyee_serveur_at  TIMESTAMP NULL,
  created_at          TIMESTAMP DEFAULT LOCALTIMESTAMP,
  updated_at          TIMESTAMP DEFAULT LOCALTIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_commandes_restaurant ON commandes (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_commandes_client ON commandes (client_id);
CREATE INDEX IF NOT EXISTS idx_commandes_statut ON commandes (statut);
CREATE INDEX IF NOT EXISTS idx_commandes_serveur ON commandes (serveur_id);
CREATE INDEX IF NOT EXISTS idx_commandes_livreur ON commandes (livreur_id);

CREATE TABLE IF NOT EXISTS commande_items (
  id          SERIAL PRIMARY KEY,
  commande_id INT NOT NULL REFERENCES commandes(id) ON DELETE CASCADE,
  menu_id     INT NULL REFERENCES menus(id) ON DELETE SET NULL,
  nom         VARCHAR(150) NOT NULL,
  prix        INT NOT NULL,
  quantite    INT NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_items_commande ON commande_items (commande_id);

CREATE TABLE IF NOT EXISTS reservations (
  id            SERIAL PRIMARY KEY,
  restaurant_id INT NOT NULL REFERENCES restaurants(id),
  client_id     INT NOT NULL REFERENCES utilisateurs(id),
  type          VARCHAR(10) NOT NULL CHECK (type IN ('table','salle','evenement')),
  table_id      INT NULL REFERENCES tables_restaurant(id) ON DELETE SET NULL,
  salle_nom     VARCHAR(100),
  personnes     INT NOT NULL,
  date          DATE NOT NULL,
  heure         TIME NOT NULL,
  duree         INT DEFAULT 120,
  statut        VARCHAR(12) DEFAULT 'en_attente' CHECK (statut IN ('en_attente','confirmee','terminee','annulee')),
  note          TEXT,
  created_at    TIMESTAMP DEFAULT LOCALTIMESTAMP,
  updated_at    TIMESTAMP DEFAULT LOCALTIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_reservations_restaurant ON reservations (restaurant_id);

CREATE TABLE IF NOT EXISTS notifications (
  id              SERIAL PRIMARY KEY,
  destinataire_id INT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  restaurant_id   INT NULL,
  type            VARCHAR(25) NOT NULL CHECK (type IN ('commande_sur_place','commande_livraison','commande_emporter','reservation_table','reservation_salle','evenement','statut_commande','validation_compte','reclamation','livreur_arrive')),
  titre           VARCHAR(200) NOT NULL,
  message         TEXT NOT NULL,
  ref_id          INT NULL,
  ref_type        VARCHAR(12) NULL CHECK (ref_type IN ('commande','reservation','reclamation','utilisateur')),
  lue             SMALLINT DEFAULT 0,
  created_at      TIMESTAMP DEFAULT LOCALTIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_notifications_dest ON notifications (destinataire_id, lue);

CREATE TABLE IF NOT EXISTS livreurs_profil (
  id               SERIAL PRIMARY KEY,
  utilisateur_id   INT UNIQUE NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  vehicule         VARCHAR(10) DEFAULT 'moto' CHECK (vehicule IN ('moto','velo','voiture','tricycle')),
  immatriculation  VARCHAR(50),
  document_id      VARCHAR(255),
  matricule        VARCHAR(50) NULL,
  photo_plaque     VARCHAR(255) NULL,
  photo_vehicule   VARCHAR(255) NULL,
  verification     VARCHAR(12) NOT NULL DEFAULT 'a_completer' CHECK (verification IN ('a_completer','en_attente','verifie','refuse')),
  motif_refus      VARCHAR(255) NULL,
  verifie_at       TIMESTAMP NULL,
  verifie_par      INT NULL,
  statut_presence  VARCHAR(10) DEFAULT 'hors_ligne' CHECK (statut_presence IN ('en_ligne','hors_ligne')),
  note_moyenne     NUMERIC(3,2) DEFAULT 0,
  total_livraisons INT DEFAULT 0,
  gains_totaux     INT DEFAULT 0,
  created_at       TIMESTAMP DEFAULT LOCALTIMESTAMP
);

CREATE TABLE IF NOT EXISTS publicites (
  id            SERIAL PRIMARY KEY,
  restaurant_id INT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  annonceur     VARCHAR(150) NOT NULL,
  type          VARCHAR(100) NOT NULL,
  titre         VARCHAR(200) NOT NULL,
  image         VARCHAR(255),
  statut        VARCHAR(12) DEFAULT 'en_attente' CHECK (statut IN ('en_attente','active','expiree','rejetee')),
  date_debut    DATE,
  date_fin      DATE,
  created_at    TIMESTAMP DEFAULT LOCALTIMESTAMP
);

CREATE TABLE IF NOT EXISTS avis (
  id            SERIAL PRIMARY KEY,
  restaurant_id INT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  client_id     INT NOT NULL REFERENCES utilisateurs(id),
  commande_id   INT NOT NULL REFERENCES commandes(id),
  note          SMALLINT NOT NULL CHECK (note BETWEEN 1 AND 5),
  commentaire   TEXT,
  created_at    TIMESTAMP DEFAULT LOCALTIMESTAMP,
  CONSTRAINT unique_avis UNIQUE (commande_id)
);

CREATE TABLE IF NOT EXISTS evenements (
  id             SERIAL PRIMARY KEY,
  restaurant_id  INT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  type           VARCHAR(10) NOT NULL CHECK (type IN ('brunch','soiree','match','buffet','concert','autre')),
  titre          VARCHAR(200) NOT NULL,
  description    TEXT,
  image          VARCHAR(255),
  date_evenement DATE NOT NULL,
  heure_debut    TIME NOT NULL,
  heure_fin      TIME,
  prix_entree    INT DEFAULT 0,
  capacite_max   INT DEFAULT 50,
  statut         VARCHAR(10) DEFAULT 'a_venir' CHECK (statut IN ('a_venir','en_cours','termine','annule')),
  publie         SMALLINT DEFAULT 0,
  created_at     TIMESTAMP DEFAULT LOCALTIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_evenements_restaurant ON evenements (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_evenements_date ON evenements (date_evenement);

CREATE TABLE IF NOT EXISTS ws_sessions (
  id             SERIAL PRIMARY KEY,
  utilisateur_id INT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  socket_id      VARCHAR(100) NOT NULL,
  connected_at   TIMESTAMP DEFAULT LOCALTIMESTAMP
);

CREATE TABLE IF NOT EXISTS reclamations (
  id            SERIAL PRIMARY KEY,
  restaurant_id INT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  client_id     INT NOT NULL REFERENCES utilisateurs(id),
  commande_id   INT NOT NULL REFERENCES commandes(id),
  sujet         VARCHAR(150) NOT NULL,
  message       TEXT NOT NULL,
  statut        VARCHAR(12) DEFAULT 'en_attente' CHECK (statut IN ('en_attente','en_cours','resolue','rejetee')),
  reponse       TEXT,
  created_at    TIMESTAMP DEFAULT LOCALTIMESTAMP,
  updated_at    TIMESTAMP DEFAULT LOCALTIMESTAMP
);

-- Codes SMS : DexNotify génère et vérifie le code ; cette table limite les envois et garde la preuve de vérification
CREATE TABLE IF NOT EXISTS verifications_telephone (
  id            SERIAL PRIMARY KEY,
  telephone     VARCHAR(20) NOT NULL,
  objet         VARCHAR(20) NOT NULL CHECK (objet IN ('inscription','reinitialisation')),
  envois        INT NOT NULL DEFAULT 0,
  fenetre_debut TIMESTAMP NOT NULL,
  dernier_envoi TIMESTAMP NULL,
  essais        INT NOT NULL DEFAULT 0,
  verifie_at    TIMESTAMP NULL,
  created_at    TIMESTAMP DEFAULT LOCALTIMESTAMP,
  CONSTRAINT uq_verif_tel_objet UNIQUE (telephone, objet)
);

-- Statut « prete » (à emporter) ajouté aux bases déjà créées
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commandes_statut_check' AND conrelid = 'commandes'::regclass
              AND pg_get_constraintdef(oid) NOT LIKE '%prete%') THEN
    ALTER TABLE commandes DROP CONSTRAINT commandes_statut_check;
    ALTER TABLE commandes ADD CONSTRAINT commandes_statut_check
      CHECK (statut IN ('en_preparation','confirmee','prete','en_route','servie','livree','annulee'));
  END IF;
END $$;

-- Qui a annulé la commande : client, restaurant ou admin
ALTER TABLE commandes ADD COLUMN IF NOT EXISTS annulee_par VARCHAR(12) NULL;
-- Livraison : passage du livreur au restaurant, puis arrivée chez le client (alerte sonore)
ALTER TABLE commandes ADD COLUMN IF NOT EXISTS recuperee_at TIMESTAMP NULL;
ALTER TABLE commandes ADD COLUMN IF NOT EXISTS arrivee_at TIMESTAMP NULL;
-- Bases créées avant l'alerte d'arrivée : le type de notification « livreur_arrive » est ajouté
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'notifications'::regclass AND conname = 'notifications_type_check'
                    AND pg_get_constraintdef(oid) LIKE '%livreur_arrive%') THEN
    ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
    ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
      CHECK (type IN ('commande_sur_place','commande_livraison','commande_emporter','reservation_table','reservation_salle','evenement','statut_commande','validation_compte','reclamation','livreur_arrive'));
  END IF;
END $$;
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS email_verifie SMALLINT NOT NULL DEFAULT 0;

-- Personnel d'un restaurant (gérant, réceptionniste, comptable...) : les droits du poste sont dans src/services/acces.js
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS poste VARCHAR(20) NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'utilisateurs'::regclass AND conname = 'utilisateurs_role_check'
                    AND pg_get_constraintdef(oid) LIKE '%personnel%') THEN
    ALTER TABLE utilisateurs DROP CONSTRAINT IF EXISTS utilisateurs_role_check;
    ALTER TABLE utilisateurs ADD CONSTRAINT utilisateurs_role_check
      CHECK (role IN ('admin','restaurant','client','livreur','serveur','personnel'));
  END IF;
END $$;

-- Codes envoyés par email : créés et vérifiés par l'API, seule leur empreinte est enregistrée
CREATE TABLE IF NOT EXISTS verifications_email (
  id            SERIAL PRIMARY KEY,
  email         VARCHAR(150) NOT NULL,
  objet         VARCHAR(20) NOT NULL CHECK (objet IN ('inscription','reinitialisation')),
  code_hash     VARCHAR(64) NULL,
  envois        INT NOT NULL DEFAULT 0,
  fenetre_debut TIMESTAMP NOT NULL,
  dernier_envoi TIMESTAMP NULL,
  essais        INT NOT NULL DEFAULT 0,
  verifie_at    TIMESTAMP NULL,
  created_at    TIMESTAMP DEFAULT LOCALTIMESTAMP,
  CONSTRAINT uq_verif_email_objet UNIQUE (email, objet)
);

-- Images publiques (plats, restaurants, profils) : copie dans la base, car le disque de l'hébergeur
-- gratuit est vidé à chaque redémarrage. Les documents des livreurs vont dans documents_prives.
CREATE TABLE IF NOT EXISTS fichiers (
  id         SERIAL PRIMARY KEY,
  chemin     VARCHAR(255) NOT NULL UNIQUE,
  contenu    BYTEA NOT NULL,
  created_at TIMESTAMP DEFAULT LOCALTIMESTAMP
);

-- Documents des livreurs (pièce, plaque, véhicule) : jamais servis publiquement, lus par l'administration seulement
CREATE TABLE IF NOT EXISTS documents_prives (
  id         SERIAL PRIMARY KEY,
  nom        VARCHAR(255) NOT NULL UNIQUE,
  contenu    BYTEA NOT NULL,
  created_at TIMESTAMP DEFAULT LOCALTIMESTAMP
);

-- ── Traçabilité : qui a fait quoi (services/journal.js), conservée 12 mois ──
CREATE TABLE IF NOT EXISTS journal_actions (
  id             SERIAL PRIMARY KEY,
  utilisateur_id INT NULL REFERENCES utilisateurs(id) ON DELETE SET NULL,
  nom            VARCHAR(100) NOT NULL,
  role           VARCHAR(12) NOT NULL,
  poste          VARCHAR(20) NULL,
  restaurant_id  INT NULL REFERENCES restaurants(id) ON DELETE SET NULL,
  action         VARCHAR(40) NOT NULL,
  detail         VARCHAR(600) NOT NULL,
  cible_type     VARCHAR(20) NULL,
  cible_id       INT NULL,
  created_at     TIMESTAMP DEFAULT LOCALTIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_journal_date ON journal_actions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_journal_resto ON journal_actions (restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_journal_cible ON journal_actions (cible_type, cible_id);

-- ── Paiements encaissés par MATAMANI (publicités, abonnements) : chacun a son reçu ──
CREATE TABLE IF NOT EXISTS paiements (
  id            SERIAL PRIMARY KEY,
  type          VARCHAR(12) NOT NULL CHECK (type IN ('publicite','abonnement')),
  restaurant_id INT NULL REFERENCES restaurants(id) ON DELETE SET NULL,
  payeur        VARCHAR(150) NOT NULL,
  ref_id        INT NULL,
  libelle       VARCHAR(300) NOT NULL,
  montant       INT NOT NULL CHECK (montant > 0),
  mode          VARCHAR(15) NOT NULL CHECK (mode IN ('especes','mobile_money','carte','virement')),
  encaisse_par  INT NULL REFERENCES utilisateurs(id) ON DELETE SET NULL,
  created_at    TIMESTAMP DEFAULT LOCALTIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_paiements_resto ON paiements (restaurant_id);

-- Réglages modifiables par l'administration (tarifs)
CREATE TABLE IF NOT EXISTS reglages (
  id     SERIAL PRIMARY KEY,
  cle    VARCHAR(40) NOT NULL UNIQUE,
  valeur VARCHAR(200) NOT NULL
);

-- ── Publicités : diffusion dans l'application, prix, suivi ──
ALTER TABLE publicites ALTER COLUMN restaurant_id DROP NOT NULL; -- annonceur extérieur à la plateforme
ALTER TABLE publicites ADD COLUMN IF NOT EXISTS description VARCHAR(300) NULL;
ALTER TABLE publicites ADD COLUMN IF NOT EXISTS lien VARCHAR(300) NULL;
ALTER TABLE publicites ADD COLUMN IF NOT EXISTS motif_refus VARCHAR(255) NULL;
ALTER TABLE publicites ADD COLUMN IF NOT EXISTS priorite SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE publicites ADD COLUMN IF NOT EXISTS montant INT NOT NULL DEFAULT 0;
ALTER TABLE publicites ADD COLUMN IF NOT EXISTS paiement_id INT NULL REFERENCES paiements(id) ON DELETE SET NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'publicites'::regclass AND conname = 'publicites_statut_check'
                    AND pg_get_constraintdef(oid) LIKE '%en_pause%') THEN
    ALTER TABLE publicites DROP CONSTRAINT IF EXISTS publicites_statut_check;
    ALTER TABLE publicites ADD CONSTRAINT publicites_statut_check CHECK (statut IN ('en_attente','active','en_pause','expiree','rejetee'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'notifications'::regclass AND conname = 'notifications_type_check'
                    AND pg_get_constraintdef(oid) LIKE '%publicite%') THEN
    ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
    ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
      CHECK (type IN ('commande_sur_place','commande_livraison','commande_emporter','reservation_table','reservation_salle','evenement','statut_commande','validation_compte','reclamation','livreur_arrive','publicite'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS publicites_jours (
  id           SERIAL PRIMARY KEY,
  publicite_id INT NOT NULL REFERENCES publicites(id) ON DELETE CASCADE,
  jour         DATE NOT NULL,
  vues         INT NOT NULL DEFAULT 0,
  clics        INT NOT NULL DEFAULT 0,
  CONSTRAINT uq_pub_jour UNIQUE (publicite_id, jour)
);

-- ── Avis : signalement par les clients, masquage par l'administration ──
ALTER TABLE avis ADD COLUMN IF NOT EXISTS masque SMALLINT NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS avis_signalements (
  id         SERIAL PRIMARY KEY,
  avis_id    INT NOT NULL REFERENCES avis(id) ON DELETE CASCADE,
  client_id  INT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  motif      VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT LOCALTIMESTAMP,
  CONSTRAINT uq_signalement UNIQUE (avis_id, client_id)
);

-- ── « J'aime » des clients sur les restaurants : un seul par client et par restaurant ──
CREATE TABLE IF NOT EXISTS restaurants_aimes (
  id            SERIAL PRIMARY KEY,
  restaurant_id INT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  client_id     INT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  created_at    TIMESTAMP DEFAULT LOCALTIMESTAMP,
  CONSTRAINT uq_aime UNIQUE (restaurant_id, client_id)
);
CREATE INDEX IF NOT EXISTS idx_aimes_client ON restaurants_aimes (client_id);

-- ── Téléphones à prévenir même application fermée (services/push.js) ──
-- token_version : celle de la session au moment de l'enregistrement ; une session fermée ne reçoit plus rien
CREATE TABLE IF NOT EXISTS appareils (
  id             SERIAL PRIMARY KEY,
  utilisateur_id INT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  jeton          VARCHAR(500) NOT NULL UNIQUE,
  token_version  INT NOT NULL,
  vu_at          TIMESTAMP DEFAULT LOCALTIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_appareils_utilisateur ON appareils (utilisateur_id);

-- Déclencheurs updated_at
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['entreprises_livraison','utilisateurs','restaurants','commandes','reservations','reclamations'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_updated_at') THEN
      EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION maj_updated_at()', 'trg_' || t || '_updated_at', t);
    END IF;
  END LOOP;
END $$;
