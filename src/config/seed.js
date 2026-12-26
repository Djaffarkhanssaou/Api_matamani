// npm run db:seed — données de démonstration
const bcrypt = require('bcryptjs');
require('dotenv').config();
const db = require('./database');
const { migrate } = require('./migrate');

const jour = (decalage) => {
  const d = new Date();
  d.setDate(d.getDate() + decalage);
  return d.toISOString().slice(0, 10);
};

// Restaurant de chaque utilisateur, rattaché après la création des restaurants (clés étrangères)
const rattachements = [];

async function insert(conn, table, colonnes, lignes) {
  const iResto = table === 'utilisateurs' ? colonnes.indexOf('restaurant_id') : -1;
  if (iResto > -1) {
    lignes = lignes.map((l) => {
      if (l[iResto] !== null) rattachements.push([l[0], l[iResto]]);
      const copie = [...l]; copie[iResto] = null; return copie;
    });
  }
  const sql = `INSERT INTO ${table} (${colonnes.join(',')}) VALUES ?`;
  await conn.query(sql, [lignes]);
  if (table === 'restaurants') {
    for (const [uid, rid] of rattachements) await conn.query('UPDATE utilisateurs SET restaurant_id = ? WHERE id = ?', [rid, uid]);
    rattachements.length = 0;
  }
}

async function seed() {
  // Les comptes de démonstration ont des mots de passe connus : jamais en production
  if (process.env.NODE_ENV === 'production' && !process.argv.includes('--production')) {
    console.error('Arrêt : ce script crée des comptes de démonstration aux mots de passe publics. Ne l\'utilisez pas en production.');
    process.exit(1);
  }
  const conn = await db.getConnection();
  await migrate(conn);
  // Garde-fou : ce script vide toutes les tables. On refuse s'il existe des comptes réels.
  const LOGINS_DEMO = [
    'admin', 'teranga', 'cafesandaga', 'ngorplage', 'pizzacorniche', 'dibiterie', 'moussa', 'awa', 'ibrahima', 'cheikh', 'fatou', 'mamadou', 'ousmane',
    // anciens comptes de démonstration (version Comores), remplacés par ce script
    'couraya', 'mocafe', 'itsandra', 'comorepizza', 'best269', 'ahmed', 'fatouma', 'alimadi', 'kamil', 'nasra', 'said', 'omar',
  ];
  const [[{ n: reels }]] = await conn.query(
    'SELECT COUNT(*) AS n FROM utilisateurs WHERE nom_utilisateur NOT IN (?)', [LOGINS_DEMO]);
  if (reels > 0 && !process.argv.includes('--confirmer')) {
    console.error(`Arrêt : ${reels} compte(s) hors démonstration dans la base. Ce script efface TOUTES les données.`);
    console.error('Pour ne mettre à jour que les comptes de démonstration : npm run db:demo');
    console.error('Pour tout effacer volontairement : node src/config/seed.js --confirmer');
    await conn.end();
    await db.end();
    process.exit(1);
  }

  console.log('Insertion des données de démonstration...');
  const h = (p) => bcrypt.hashSync(p, 12);

  const TABLES = ['fichiers', 'documents_prives', 'reclamations', 'avis', 'promotions', 'evenements', 'notifications', 'commande_items',
    'commandes', 'reservations', 'publicites', 'menus', 'tables_restaurant', 'livreurs_profil',
    'ws_sessions', 'journal_actions', 'paiements', 'publicites_jours', 'avis_signalements', 'restaurants_aimes', 'appareils', 'verifications_telephone', 'verifications_email', 'utilisateurs', 'restaurants', 'entreprises_livraison'];
  await conn.beginTransaction();
  await conn.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);

  const U = ['id', 'role', 'nom', 'nom_utilisateur', 'email', 'telephone', 'mot_de_passe', 'statut', 'restaurant_id', 'telephone_verifie'];
  await insert(conn, 'utilisateurs', U, [
    [1,  'admin',      'Admin MATAMANI',     'admin',         'admin@matamani.sn',     '+221 77 000 00 00', h('Admin2025!'),   'actif',      null, 1],
    [2,  'restaurant', 'Le Teranga',         'teranga',       'teranga@matamani.sn',   '+221 77 000 01 01', h('Resto2025!'),   'actif',      1,    1],
    [3,  'restaurant', 'Café Sandaga',       'cafesandaga',   'sandaga@matamani.sn',   '+221 77 000 01 02', h('Resto2025!'),   'actif',      2,    1],
    [4,  'restaurant', 'Ngor Plage Grill',   'ngorplage',     'ngorplage@matamani.sn', '+221 77 000 01 03', h('Resto2025!'),   'en_attente', 3,    1],
    [5,  'restaurant', 'Pizza Corniche',     'pizzacorniche', null,                    '+221 77 000 01 04', h('Resto2025!'),   'actif',      4,    1],
    [6,  'restaurant', 'Dibiterie Médina',   'dibiterie',     null,                    '+221 77 000 01 05', h('Resto2025!'),   'actif',      5,    1],
    [20, 'client',     'Moussa Diop',        'moussa',        'moussa@matamani.sn',    '+221 77 000 02 01', h('Client2025!'),  'actif',      null, 1],
    [21, 'client',     'Awa Ndiaye',         'awa',           null,                    '+221 76 000 02 02', h('Client2025!'),  'actif',      null, 1],
    [30, 'livreur',    'Ibrahima Fall',      'ibrahima',      'ibrahima@matamani.sn',  '+221 77 000 03 01', h('Livreur2025!'), 'actif',      1,    1],
    [31, 'livreur',    'Cheikh Sarr',        'cheikh',        null,                    '+221 78 000 03 02', h('Livreur2025!'), 'actif',      1,    1],
    [40, 'serveur',    'Fatou Sow',          'fatou',         'fatou@matamani.sn',     '+221 77 000 04 01', h('Serveur2025!'), 'actif',      1,    1],
  ]);

  await insert(conn, 'restaurants',
    ['id', 'proprietaire_id', 'nom', 'description', 'adresse', 'telephone', 'email', 'statut', 'abonnement', 'latitude', 'longitude', 'note_moyenne'], [
    [1, 2, 'Le Teranga',       'Cuisine sénégalaise traditionnelle : thiéboudienne, yassa, mafé.', 'Rue Carnot, Plateau, Dakar',     '+221 33 800 01 01', 'teranga@matamani.sn',   'actif',      'premium',  14.6680, -17.4380, 4.8],
    [2, 3, 'Café Sandaga',     'Café Touba, petit-déjeuner et sandwichs au cœur de Dakar.',          'Avenue Lamine Guèye, Dakar',     '+221 77 000 01 02', 'sandaga@matamani.sn',   'actif',      'standard', 14.6720, -17.4330, 4.5],
    [3, 4, 'Ngor Plage Grill', 'Poissons et fruits de mer grillés, terrasse face à l\'île de Ngor.',  'Plage de Ngor, Dakar',           '+221 77 000 01 03', 'ngorplage@matamani.sn', 'en_attente', 'premium',  14.7510, -17.5140, 0],
    [4, 5, 'Pizza Corniche',   'Pizzas au feu de bois sur la Corniche Ouest.',                      'Corniche Ouest, Fann, Dakar',    '+221 77 000 01 04', null,                    'actif',      'standard', 14.6930, -17.4700, 4.6],
    [5, 6, 'Dibiterie Médina', 'Dibi d\'agneau, brochettes et grillades à la sénégalaise.',          'Rue 11, Médina, Dakar',          '+221 77 000 01 05', null,                    'actif',      'standard', 14.6850, -17.4490, 4.7],
  ]);

  await insert(conn, 'entreprises_livraison', ['id', 'nom', 'telephone', 'email', 'adresse', 'statut'], [
    [1, 'Dakar Express Livraison', '+221 77 000 05 00', 'contact@dakarexpress.sn', 'Liberté 6, Dakar', 'actif'],
  ]);
  // Livreur d'une entreprise partenaire : sans restaurant, il prend les livraisons des restaurants sans livreur propre
  await insert(conn, 'utilisateurs',
    ['id', 'role', 'nom', 'nom_utilisateur', 'email', 'telephone', 'mot_de_passe', 'statut', 'entreprise_id', 'mdp_provisoire', 'telephone_verifie'], [
    [32, 'livreur', 'Mamadou Ba',    'mamadou', null, '+221 77 000 05 01', h('Livreur2025!'),   'actif', 1, 0, 1],
    // Compte tout juste créé par l'administration : mot de passe provisoire, documents à envoyer
    [33, 'livreur', 'Ousmane Gueye', 'ousmane', null, '+221 77 000 05 02', h('Provisoire2026'), 'actif', 1, 1, 0],
  ]);

  await insert(conn, 'livreurs_profil',
    ['utilisateur_id', 'vehicule', 'immatriculation', 'statut_presence', 'note_moyenne', 'total_livraisons'], [
    [30, 'moto', 'DK-1234-AB', 'en_ligne',   4.8, 45],
    [31, 'moto', 'DK-5678-BC', 'hors_ligne', 4.5, 28],
    [32, 'moto', 'DK-9012-CD', 'en_ligne',   4.6, 12],
    [33, 'moto', null,         'hors_ligne', 0,   0],
  ]);
  // Le livreur partenaire de démonstration est déjà vérifié (documents fictifs, non consultables)
  await conn.query("UPDATE livreurs_profil SET verification = 'verifie', matricule = 'DEL-0032', verifie_at = LOCALTIMESTAMP WHERE utilisateur_id = 32");

  // Prix en FCFA
  await insert(conn, 'menus', ['id', 'restaurant_id', 'nom', 'description', 'categorie', 'prix', 'statut'], [
    [1,  1, 'Thiéboudienne',          'Riz au poisson, légumes (chou, manioc, carotte, aubergine) et sauce tomate.', 'Plats',    3500, 'actif'],
    [2,  1, 'Yassa poulet',           'Poulet mariné au citron et aux oignons confits, riz blanc.',                  'Plats',    3000, 'actif'],
    [3,  1, 'Mafé bœuf',              'Bœuf mijoté dans une sauce à la pâte d\'arachide, riz blanc.',              'Plats',    3000, 'actif'],
    [4,  1, 'Thiébou yapp',           'Riz à la viande de mouton, oignons et épices.',                               'Plats',    3500, 'actif'],
    [5,  1, 'Domoda',                 'Ragoût de viande à la sauce tomate et à la courge, riz blanc.',              'Plats',    2500, 'actif'],
    [6,  1, 'Soupou kandja',          'Sauce gombo à l\'huile de palme, poisson et fruits de mer, riz blanc.',      'Plats',    3000, 'actif'],
    [7,  1, 'Pastels au poisson',     'Six chaussons frits farcis au poisson, sauce tomate pimentée.',               'Entrées',  1500, 'actif'],
    [8,  1, 'Fataya',                 'Quatre beignets farcis à la viande, sauce oignon.',                           'Entrées',  1500, 'actif'],
    [9,  1, 'Bissap',                 'Infusion d\'hibiscus à la menthe, bien fraîche.',                            'Boissons',  700, 'actif'],
    [10, 1, 'Jus de bouye',           'Jus de pain de singe (fruit du baobab), onctueux.',                           'Boissons',  800, 'actif'],
    [11, 1, 'Jus de gingembre',       'Gingembre frais pressé, citron et ananas.',                                   'Boissons',  700, 'actif'],
    [12, 1, 'Eau minérale',           'Bouteille 50 cl.',                                                            'Boissons',  300, 'actif'],
    [13, 1, 'Thiakry',                'Couscous de mil au lait caillé sucré, vanille et muscade.',                   'Desserts', 1000, 'actif'],
    [14, 1, 'Lakh',                   'Bouillie de mil, lait caillé sucré.',                                         'Desserts', 1000, 'actif'],
    [15, 4, 'Pizza Teranga',          'Thon, oignons façon yassa, olives, piment doux, mozzarella.',                 'Pizza',    5000, 'actif'],
    [16, 4, 'Pizza 4 fromages',       'Mozzarella, chèvre, emmental, parmesan.',                                     'Pizza',    5500, 'actif'],
    [17, 2, 'Café Touba',             'Café épicé au poivre de Sélim (djar).',                                       'Boissons',  300, 'actif'],
    [18, 2, 'Sandwich ndambé',        'Pain frais garni de haricots niébé en sauce.',                                'Snacks',    500, 'actif'],
    [19, 5, 'Dibi d\'agneau (500 g)', 'Agneau grillé au feu de bois, oignons et moutarde.',                          'Plats',    5000, 'actif'],
    [20, 5, 'Brochettes de bœuf',     'Brochettes marinées, sauce oignon pimentée.',                                 'Plats',    3000, 'actif'],
    [21, 5, 'Bissap',                 'Infusion d\'hibiscus à la menthe, bien fraîche.',                            'Boissons',  700, 'actif'],
  ]);

  await insert(conn, 'tables_restaurant', ['restaurant_id', 'numero', 'capacite', 'statut'], [
    [1, 'Table 1', 2, 'libre'], [1, 'Table 2', 4, 'occupee'], [1, 'Table 3', 4, 'libre'],
    [1, 'Table 4', 6, 'occupee'], [1, 'Table 5', 2, 'reservee'], [1, 'Table 6', 8, 'libre'],
  ]);

  await insert(conn, 'commandes',
    ['id', 'restaurant_id', 'client_id', 'type', 'table_id', 'montant_total', 'frais_livraison', 'statut', 'adresse', 'latitude', 'longitude', 'livreur_id'], [
    [1, 1, 20, 'sur_place',  4,    5200,  0,    'en_preparation', null, null, null, null],
    [2, 1, 20, 'livraison',  null, 4800,  1000, 'confirmee',      'Mermoz, villa 12, Dakar',     14.7090, -17.4720, null],
    [3, 1, 21, 'a_emporter', null, 3000,  0,    'livree',         null, null, null, null],
    // Restaurants sans livreur : ces livraisons sont proposées aux livreurs des entreprises partenaires
    [4, 4, 20, 'livraison',  null, 11500, 1000, 'confirmee',      'Point E, rue 3, Dakar',       14.6940, -17.4600, null],
    [5, 5, 21, 'livraison',  null, 6700,  1000, 'en_preparation', 'Sacré-Cœur 3, Dakar',         14.7240, -17.4640, null],
    [6, 4, 21, 'livraison',  null, 6000,  1000, 'livree',         'Ouakam, cité Avion, Dakar',   14.7230, -17.4910, 32],
  ]);
  await insert(conn, 'commande_items', ['commande_id', 'menu_id', 'nom', 'prix', 'quantite'], [
    [1, 1, 'Thiéboudienne', 3500, 1], [1, 9, 'Bissap', 700, 1], [1, 13, 'Thiakry', 1000, 1],
    [2, 3, 'Mafé bœuf', 3000, 1], [2, 10, 'Jus de bouye', 800, 1],
    [3, 2, 'Yassa poulet', 3000, 1],
    [4, 15, 'Pizza Teranga', 5000, 1], [4, 16, 'Pizza 4 fromages', 5500, 1],
    [5, 19, 'Dibi d\'agneau (500 g)', 5000, 1], [5, 21, 'Bissap', 700, 1],
    [6, 15, 'Pizza Teranga', 5000, 1],
  ]);

  await insert(conn, 'reservations', ['restaurant_id', 'client_id', 'type', 'salle_nom', 'personnes', 'date', 'heure', 'statut', 'note'], [
    [1, 20, 'table',     'Table 5',          2,  jour(1), '20:00:00', 'confirmee',  null],
    [1, 21, 'salle',     'Salle Gorée',      20, jour(3), '19:30:00', 'en_attente', 'Anniversaire'],
    [1, 20, 'evenement', 'Terrasse Teranga', 60, jour(7), '17:00:00', 'confirmee',  'Baptême'],
  ]);

  await insert(conn, 'evenements',
    ['restaurant_id', 'type', 'titre', 'description', 'date_evenement', 'heure_debut', 'prix_entree', 'capacite_max', 'publie', 'statut'], [
    [1, 'brunch', 'Brunch sénégalais du dimanche',      'Fataya, pastels, thiakry et jus locaux.',         jour(5),  '10:00:00', 5000, 40, 1, 'a_venir'],
    [1, 'soiree', 'Soirée mbalax live',                 'Orchestre mbalax, grillades et cocktails bissap.', jour(10), '21:00:00', 3000, 80, 1, 'a_venir'],
    [1, 'match',  'Match des Lions sur écran géant',    'Ambiance foot, dibi et boissons fraîches.',        jour(14), '19:00:00', 0,    60, 1, 'a_venir'],
    [2, 'buffet', 'Petit-déjeuner Café Touba',          'Café Touba, ndambé, pain et beignets à volonté.',  jour(8),  '08:00:00', 2000, 50, 1, 'a_venir'],
  ]);

  await insert(conn, 'promotions',
    ['restaurant_id', 'titre', 'description', 'type', 'valeur', 'code_promo', 'menu_id', 'commande_min', 'date_debut', 'date_fin', 'statut'], [
    [1, '10 % de bienvenue',                  'Réduction de bienvenue.',                                    'pourcentage',  10,   'BIENVENUE',   null, 0,    jour(-10), jour(120), 'active'],
    [1, '1 000 FCFA offerts dès 5 000 FCFA',  'Réduction directe dès 5 000 FCFA de commande.',              'montant_fixe', 1000, 'TERANGA1000', null, 5000, jour(-10), jour(60),  'active'],
    [2, 'Café Touba offert avec tout sandwich', 'Un Café Touba offert avec chaque sandwich commandé.',      'gratuit',      0,    'CAFETOUBA',   17,   800,  jour(-5),  jour(45),  'active'],
  ]);

  await insert(conn, 'notifications', ['destinataire_id', 'restaurant_id', 'type', 'titre', 'message', 'ref_id', 'ref_type', 'lue'], [
    [2,  1, 'commande_sur_place', 'Nouvelle commande sur place',   'Table 4 · Moussa Diop · 5 200 FCFA',      1, 'commande',    0],
    [40, 1, 'reservation_salle',  'Demande de réservation salle',  'Salle Gorée · 20 pers.',                  2, 'reservation', 0],
    [30, 1, 'commande_livraison', 'Nouvelle livraison disponible', 'Le Teranga → Mermoz · 4 800 FCFA',      2, 'commande',    0],
  ]);

  await insert(conn, 'publicites', ['restaurant_id', 'annonceur', 'type', 'titre', 'statut', 'date_debut', 'date_fin'], [
    [1, 'Le Teranga',   'Offre spéciale', 'Soirées mbalax du week-end',  'active',     jour(-3), jour(27)],
    [2, 'Café Sandaga', 'Promotion',      '-20 % sur tous les sandwichs', 'en_attente', jour(1),  jour(10)],
  ]);

  // Les identifiants ont été fixés à la main : les compteurs reprennent après le plus grand
  for (const t of TABLES) {
    await conn.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), COALESCE((SELECT MAX(id) FROM ${t}), 0) + 1, false)`);
  }
  await conn.commit();

  console.log('\nDonnées insérées.\n');
  console.log('Comptes de démonstration (nom d\'utilisateur ou téléphone / mot de passe) :');
  console.log('  Admin      : admin     / Admin2025!');
  console.log('  Restaurant : teranga   / Resto2025!');
  console.log('  Client     : moussa    / Client2025!   (ou 77 000 02 01)');
  console.log('  Livreur    : ibrahima  / Livreur2025!  (livreur du Teranga)');
  console.log('  Partenaire : mamadou   / Livreur2025!  (Dakar Express Livraison, déjà vérifié)');
  console.log('  Partenaire : ousmane   / Provisoire2026 (mot de passe provisoire, documents à envoyer)');
  console.log('  Serveur    : fatou     / Serveur2025!\n');
  conn.release();
  await db.end();
}

seed().catch(e => { console.error('Erreur :', e.message); process.exit(1); });
