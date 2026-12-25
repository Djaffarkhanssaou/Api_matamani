# MATAMANI API

API REST + WebSocket (Node.js, Express, PostgreSQL) utilisée par l'application mobile et l'espace web.

## Installation

Base de données : **PostgreSQL 14 ou plus récent**. Créer l'utilisateur et la base une fois (avec psql, en tant que postgres) :

```sql
CREATE USER matamani WITH PASSWORD 'un-mot-de-passe-solide';
CREATE DATABASE matamani OWNER matamani ENCODING 'UTF8' TEMPLATE template0;
```

```bash
cd matamani-api
cp .env.example .env      # renseigner PostgreSQL et générer JWT_SECRET
npm install
npm run db:init           # crée ou met à jour la base (peut être relancé)
npm run db:seed           # données de démonstration (efface les données existantes)
npm run dev               # http://localhost:4000
```

Base déjà en service : `npm run db:migrate` (ou simplement démarrer le serveur, la migration s'exécute au démarrage).
Les comptes existants reçoivent un nom d'utilisateur tiré de leur email (ex. `ahmed@matamani.km` → `ahmed`).

Générer un secret JWT :

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

## Comptes de démonstration (après `db:seed`)

Données fictives de Dakar (restaurants, plats sénégalais, prix en FCFA). Connexion par nom d'utilisateur **ou** numéro de téléphone.

| Rôle | Nom d'utilisateur | Téléphone | Mot de passe |
|------|-------------------|-----------|--------------|
| Admin | admin | 77 000 00 00 | Admin2025! |
| Restaurant (Le Teranga) | teranga | 77 000 01 01 | Resto2025! |
| Client | moussa | 77 000 02 01 | Client2025! |
| Livreur du Teranga | ibrahima | 77 000 03 01 | Livreur2025! |
| Livreur partenaire (Dakar Express Livraison, vérifié) | mamadou | 77 000 05 01 | Livreur2025! |
| Livreur partenaire, mot de passe provisoire | ousmane | 77 000 05 02 | Provisoire2026 |
| Serveur | fatou | 77 000 04 01 | Serveur2025! |

## Compte administrateur réel (production)

```bash
npm run admin:creer -- --login admin --nom "Administrateur MATAMANI" --telephone "77 123 45 67" --email admin@exemple.sn
```

Le mot de passe (12 caractères minimum) est demandé au clavier. Relancer la commande réinitialise le mot de passe.

## Comptes

- **Sénégal** : numéros `+221`, montants en **FCFA**, frais de livraison réglables (`FRAIS_LIVRAISON`, 1 000 FCFA par défaut).
- Les numéros sont enregistrés sous la forme `+221 77 123 45 67`, quelle que soit l'écriture saisie (`771234567`, `+221771234567`, `00221...`).
- Inscription dans l'application : **l'email ou le numéro mobile est confirmé par un code** (selon `CODE_CANAL`) avant la création du compte (voir ci-dessous).
- Connexion : nom d'utilisateur, email **ou numéro de téléphone** + mot de passe (`POST /auth/login { nom_utilisateur, mot_de_passe }`).
- **Mot de passe oublié** : code par email ou SMS puis nouveau mot de passe.
- **Suppression du compte** par son titulaire (`DELETE /auth/compte { mot_de_passe }`), exigée par Google Play et l'App Store : données personnelles effacées, commandes conservées sans identité.
- Les livreurs des **entreprises partenaires** n'ont pas de restaurant : leur compte est créé par l'administration et actif immédiatement.
- Les livreurs et serveurs choisissent leur restaurant et restent **en attente** jusqu'à validation par ce restaurant (page « Mon équipe » de l'espace web).
- Les restaurants s'inscrivent depuis l'espace web (fixe ou mobile, sans code SMS) et sont activés par l'administration.

## Personnel des restaurants

Le propriétaire (rôle `restaurant`) crée des comptes `personnel` depuis « Mon équipe » de l'espace web. Chaque compte a un poste, et chaque poste ses droits (`src/services/acces.js`) :

| Poste | Accès |
|-------|-------|
| `gerant` | Tout le fonctionnement du restaurant, sauf les comptes du personnel, les paramètres et l'abonnement |
| `receptionniste` | Commandes, réservations, tables, carte (voir, signaler un plat épuisé) |
| `comptable` | Ventes et commandes en lecture, sans les coordonnées des clients |
| `cuisine` | Commandes en lecture (sans coordonnées), « prête », plat épuisé |
| `carte` | Plats, prix, photos, promotions, événements |

- Le **serveur** garde son rôle `serveur` et travaille sur l'application mobile. Il s'inscrit lui-même (à valider), ou le propriétaire crée son compte (`poste: "serveur"`, actif tout de suite). Si le restaurant est suspendu, il ne garde l'accès que s'il lui reste des tables à clôturer.
- Une route s'ouvre au personnel avec `auth(['restaurant'], 'droit')`. Sans droit indiqué, elle lui est refusée.
- Le mot de passe donné est provisoire. Changer le poste, suspendre ou remettre le mot de passe ferme les sessions ouvertes.
- Routes (propriétaire seulement) : `GET|POST /api/restaurants/mon-restaurant/personnel`, `PUT .../:id/poste`, `PUT .../:id/statut`, `PUT .../:id/mot-de-passe`, `DELETE .../:id`, et `GET /api/restaurants/mon-restaurant/postes`.

## Code de confirmation : email ou SMS

`CODE_CANAL` choisit le canal, sans changer l'application : elle demande `GET /api/auth/code/canal` et affiche le bon écran.

| Variable | Rôle |
|---|---|
| `CODE_CANAL` | `email` ou `sms` (par défaut) |
| `BREVO_API_KEY` | clé API v3 Brevo. Sans clé, hors production : simulation, code `123456` |
| `EMAIL_EXPEDITEUR` | adresse d'expédition validée dans Brevo |
| `EMAIL_NOM` | nom affiché (défaut `MATAMANI`) |

Routes : `POST /api/auth/code/envoyer { email ou telephone, objet }` puis `POST /api/auth/code/verifier { email ou telephone, objet, code }`.
Par email, l'API crée un code à 6 chiffres et n'enregistre que son empreinte : 15 minutes, 5 essais, usage unique, mêmes limites d'envoi que les SMS.
Avec `CODE_CANAL=email`, l'email est obligatoire à l'inscription dans l'application et le numéro de téléphone n'est pas vérifié.

## Codes SMS (DexNotify)

DexNotify génère le code (6 chiffres, valable 15 minutes, 5 essais), l'envoie et le vérifie : l'API ne connaît jamais le code.

| Route | Corps | Réponse |
|---|---|---|
| `POST /api/auth/sms/envoyer` | `telephone`, `objet` (`inscription` ou `reinitialisation`) | `telephone`, `masque`, `renvoi_dans` |
| `POST /api/auth/sms/verifier` | `telephone`, `objet`, `code` | `jeton_verification` (30 min, usage unique) |
| `POST /api/auth/register` | champs habituels + `jeton_verification` | compte créé, `telephone_verifie = 1` |
| `POST /api/auth/mot-de-passe/reinitialiser` | `telephone`, `jeton_verification`, `nouveau_mot_de_passe` | sessions précédentes fermées |

Protections : 1 code par minute et 5 par heure pour un numéro, 15 par heure par adresse IP ; un numéro déjà inscrit est refusé à l'inscription ;
pour « mot de passe oublié », un numéro inconnu reçoit la même réponse mais aucun SMS n'est envoyé (pas de fuite, pas de coût).

Configuration (`.env`) :

| Variable | Rôle |
|---|---|
| `DEXNOTIFY_API_KEY` | `dxn_stag_...` (test, aucun SMS réel) puis `dxn_prod_...` (SMS réels). **Obligatoire en production** |
| `DEXNOTIFY_SENDER` | nom d'expéditeur approuvé dans DexNotify (ex. `MATAMANI`) ; vide = `DEXCONNECT` |
| `DEXNOTIFY_CHANNEL` | `sms` (par défaut) ou `whatsapp` |
| `SMS_CODE_SIMULATION` | sans clé, hors production : aucun SMS, ce code est accepté (défaut `123456`, affiché dans la console) |

`GET /api/health` indique le mode SMS : `simulation`, `staging` ou `production`.

## Étapes d'une commande

Une commande n'avance que dans cet ordre ; tout autre changement est refusé (409), même simultané.

| Type | Étapes |
|---|---|
| Livraison | en préparation → confirmée (restaurant) → en route (livreur) → terminée (livreur) |
| À emporter | en préparation → confirmée → prête (client prévenu) → terminée |
| Sur place | en préparation → confirmée (transmise au serveur, table occupée) → servie → clôturée (table libérée) |

- Le client peut annuler (`PUT /commandes/:id/annuler`) tant que le restaurant n'a pas accepté.
- Le restaurant peut refuser ou annuler jusqu'à la fin (sauf une commande servie), et reprendre une livraison à un livreur empêché (`en_route` → `confirmee`).
- Livreur suspendu : ses livraisons sont reproposées. Restaurant suspendu : ses commandes en attente sont annulées et les clients prévenus.

## Flux principaux

**Commande sur place** : le client commande (avec sa table) → le restaurant reçoit une notification en direct et voit le détail (photo, téléphone, plats, note) → il l'envoie à un serveur (`PUT /commandes/:id/envoyer-serveur`) → le serveur reçoit la commande détaillée et la marque servie puis clôturée.

**Livraison** : le client partage son adresse et sa position GPS → le restaurant accepte → les livreurs en ligne du restaurant sont notifiés. Si le restaurant n'a aucun livreur actif, ce sont les livreurs en ligne des entreprises de livraison partenaires qui sont notifiés et peuvent accepter la livraison → un seul peut accepter → itinéraire jusqu'au client, position du livreur transmise au client en direct (`PUT /livreur/position`) → livraison validée une seule fois.

## Sécurité

- Jetons JWT (HS256) vérifiés en base à chaque requête : compte suspendu ou session révoquée (déconnexion, changement de mot de passe) refusés immédiatement.
- Mots de passe bcrypt (coût 12), blocage 15 min après 5 échecs, message identique que le compte existe ou non.
- Limitation de débit (connexion, inscription, API), CORS limité à `CORS_ORIGINS`, en-têtes Helmet.
- Requêtes SQL paramétrées, validation de toutes les entrées, contrôle d'appartenance sur chaque ressource.
- Prix et réductions toujours recalculés côté serveur.
- Fichiers : extension, type et signature binaire vérifiés, noms aléatoires, 5 Mo maximum.
- Les erreurs internes ne sont jamais renvoyées au client (journalisées côté serveur).
- En production : `NODE_ENV=production`, HTTPS derrière un proxy (`TRUST_PROXY=1`), secret JWT de 32 caractères minimum (obligatoire).

## Entreprises de livraison partenaires

Un restaurant « sans livreur » est un restaurant qui n'a aucun livreur actif rattaché. Ses livraisons sont visibles et acceptables par les livreurs de toutes les entreprises partenaires actives ; ceux d'un restaurant ne voient que les livraisons de leur restaurant. Une fois acceptée, la livraison appartient au livreur (itinéraire, appel du client, position en direct, validation).

| Route (admin) | Rôle |
|---|---|
| `GET /api/admin/entreprises` | liste avec nombre de livreurs et de livraisons |
| `POST /api/admin/entreprises` | ajoute une entreprise (`nom`, `telephone`, `email`, `adresse`) |
| `PUT /api/admin/entreprises/:id/statut` | `actif` / `suspendu` (suspendre ferme les sessions de ses livreurs) |
| `POST /api/admin/entreprises/:id/livreurs` | crée un compte livreur de l'entreprise (mot de passe provisoire, à changer à la première connexion) |
| `GET /api/admin/livreurs/:id/verification` | informations déclarées par le livreur (matricule, plaque, véhicule) |
| `GET /api/admin/livreurs/:id/documents/:type` | document (`piece`, `plaque`, `vehicule`) : réservé à l'administration |
| `PUT /api/admin/livreurs/:id/verification` | `verifie` ou `refuse` (motif obligatoire) |

### Vérification d'un livreur partenaire

1. L'administration crée le compte : le mot de passe est **provisoire**, toutes les routes sont refusées (`MDP_PROVISOIRE`) tant que le livreur ne l'a pas changé (`PUT /api/auth/password`).
2. Le livreur renseigne son matricule, sa plaque et son véhicule et joint trois documents : pièce de matricule (image ou PDF), photo de la plaque, photo du véhicule (`PUT /api/livreur/verification`, multipart `piece`, `plaque`, `vehicule`).
3. L'administration compare avec la liste fournie par l'entreprise partenaire, puis valide ou refuse avec un motif ; le livreur est notifié.
4. Tant que le compte n'est pas **vérifié**, le livreur ne voit aucune commande, ne peut pas en accepter et ne reçoit aucune notification de livraison.

Les documents sont enregistrés dans `uploads_prives/livreurs/`, jamais servi publiquement : seule l'API les lit, pour l'administration.

## WebSocket

`ws://hote:4000/ws`, avec les sous-protocoles `matamani` et le jeton JWT (en-tête `Sec-WebSocket-Protocol`)

| Message | Destinataire |
|---|---|
| `NEW_COMMANDE` | restaurant |
| `COMMANDE_ASSIGNEE` | serveur choisi |
| `NEW_LIVRAISON`, `LIVRAISON_PRISE` | livreurs du restaurant, ou livreurs partenaires si le restaurant n'a pas de livreur |
| `COMMANDE_STATUT_UPDATE` | client, restaurant, serveur, livreur |
| `LIVREUR_POSITION` | client |
| `NEW_RESERVATION`, `RESERVATION_STATUT_UPDATE` | restaurant, serveurs, client |
| `NEW_NOTIFICATION`, `PENDING_NOTIFICATIONS` | destinataire |

## Sécurité et mise en production

- **Secrets** : `JWT_SECRET` (API) et `SESSION_SECRET` (web) de 48 octets aléatoires minimum ; les serveurs refusent de démarrer en production avec un secret trop court. Ne versionnez jamais les fichiers `.env`.
- **HTTPS** : placez l'API et le site web derrière un proxy HTTPS, avec `NODE_ENV=production` et `TRUST_PROXY=1`. L'application mobile refuse le `http` en version publiée.
- **Journaux du proxy** : le jeton du temps réel voyage dans l'en-tête `Sec-WebSocket-Protocol`, jamais dans l'adresse. Ne journalisez pas les en-têtes d'authentification.
- **Base de données** : utilisez un compte PostgreSQL dédié, propriétaire de la base `matamani`, et non `postgres`. Sauvegarde : `pg_dump -Fc matamani > matamani.dump`.
- **Comptes de démonstration** : `npm run db:seed` et `npm run db:demo` créent des comptes aux mots de passe connus ; ils refusent de s'exécuter en production. Créez le compte administrateur réel autrement et ne gardez aucun compte de démonstration.
- **Fichiers** : les images publiques sont dans `uploads/`. Les documents des livreurs (justificatif d'inscription, matricule, plaque, véhicule) sont dans `uploads_prives/`, jamais servi publiquement : ne l'exposez pas depuis le proxy. Tous sont aussi copiés dans la base (tables `fichiers` et `documents_prives`) : une sauvegarde de la base suffit, et elle est aussi confidentielle que ces documents.
- **Protections en place** : mots de passe hachés (bcrypt), blocage temporaire après des échecs de connexion, limites de requêtes, requêtes SQL paramétrées, contrôle du contenu réel des fichiers envoyés, prix recalculés côté serveur, jetons révoqués à la déconnexion et au changement de mot de passe, protection CSRF et en-têtes de sécurité sur le site web, origine des navigateurs contrôlée pour l'API et le temps réel.

## Déploiement sur Render

Le fichier `render.yaml` décrit le déploiement : l'API et un disque permanent
(`/var/data`, indiqué par `STOCKAGE_DIR`) pour les photos et les documents des livreurs.
La base PostgreSQL est hébergée chez [Neon](https://neon.tech).

1. Chez Neon : créer un projet (région **AWS Europe Central 1 · Frankfurt**, la plus proche du Sénégal),
   puis copier la chaîne de connexion (bouton **Connect**, option « Connection pooling » désactivée).
2. Sur https://dashboard.render.com, **New → Blueprint**, choisir ce dépôt.
3. Renseigner les secrets demandés : `DATABASE_URL` (chaîne Neon), `DEXNOTIFY_API_KEY` (clé `dxn_prod_…`)
   et `DEXNOTIFY_SENDER` (facultatif). `JWT_SECRET` est généré automatiquement, `DB_SSL=true` est déjà réglé.
4. Au premier démarrage, l'API crée les tables. Créer ensuite le compte administrateur depuis
   l'onglet **Shell** du service : `npm run admin:creer -- --login admin --nom "..." --telephone "..."`.
5. Adresse de l'API : `https://<service>.onrender.com`. Côté site web (Vercel) :
   `API_URL=https://<service>.onrender.com/api` et `WS_URL=wss://<service>.onrender.com/ws`.
6. Si le site web a une autre adresse que `https://matamani.vercel.app`, l'ajouter dans `CORS_ORIGINS`.

Un disque permanent n'est disponible qu'avec une offre payante (Starter). Sans disque, les fichiers
envoyés seraient effacés à chaque redéploiement.
