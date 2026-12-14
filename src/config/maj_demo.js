/**
 * Mise à jour des comptes de démonstration, sans toucher aux autres données.
 *
 *   npm run db:demo:apercu   affiche ce qui serait modifié, n'écrit rien
 *   npm run db:demo          applique la mise à jour
 *
 * Les comptes sont retrouvés par nom d'utilisateur ou par email, puis mis à jour
 * sur place (mêmes identifiants internes, donc commandes et menus conservés).
 * Les comptes absents sont créés. Les anciennes sessions de ces comptes sont
 * invalidées. Les comptes réels (clients, restaurants inscrits) ne sont jamais
 * modifiés ni supprimés.
 */
const bcrypt = require('bcryptjs');
require('dotenv').config();
const db = require('./database');
const { migrate } = require('./migrate');

const APERCU = process.argv.includes('--apercu');
const FORCER = process.argv.includes('--forcer');

const RESTAURANTS = {
  teranga: { nom: 'Le Teranga', description: 'Cuisine sénégalaise traditionnelle : thiéboudienne, yassa, mafé.', adresse: 'Rue Carnot, Plateau, Dakar', telephone: '+221 33 800 01 01', email: 'teranga@matamani.sn', statut: 'actif', abonnement: 'premium', lat: 14.668, lng: -17.438 },
  cafesandaga: { nom: 'Café Sandaga', description: 'Café Touba, petit-déjeuner et sandwichs au cœur de Dakar.', adresse: 'Avenue Lamine Guèye, Dakar', telephone: '+221 77 000 01 02', email: 'sandaga@matamani.sn', statut: 'actif', abonnement: 'standard', lat: 14.672, lng: -17.433 },
  ngorplage: { nom: 'Ngor Plage Grill', description: "Poissons et fruits de mer grillés, terrasse face à l'île de Ngor.", adresse: 'Plage de Ngor, Dakar', telephone: '+221 77 000 01 03', email: 'ngorplage@matamani.sn', statut: 'en_attente', abonnement: 'premium', lat: 14.751, lng: -17.514 },
  pizzacorniche: { nom: 'Pizza Corniche', description: 'Pizzas au feu de bois sur la Corniche Ouest.', adresse: 'Corniche Ouest, Fann, Dakar', telephone: '+221 77 000 01 04', email: null, statut: 'actif', abonnement: 'standard', lat: 14.693, lng: -17.47 },
  dibiterie: { nom: 'Dibiterie Médina', description: "Dibi d'agneau, brochettes et grillades à la sénégalaise.", adresse: 'Rue 11, Médina, Dakar', telephone: '+221 77 000 01 05', email: null, statut: 'actif', abonnement: 'standard', lat: 14.685, lng: -17.449 },
};

const ENTREPRISE = { nom: 'Dakar Express Livraison', telephone: '+221 77 000 05 00', email: 'contact@dakarexpress.sn', adresse: 'Liberté 6, Dakar' };

// Les propriétaires de restaurant passent en premier : les autres en dépendent.
const COMPTES = [
  { role: 'admin', nom: 'Admin MATAMANI', login: 'admin', email: 'admin@matamani.sn', tel: '+221 77 000 00 00', mdp: 'Admin2025!', statut: 'actif' },
  { role: 'restaurant', nom: 'Le Teranga', login: 'teranga', email: 'teranga@matamani.sn', tel: '+221 77 000 01 01', mdp: 'Resto2025!', statut: 'actif', resto: 'teranga' },
  { role: 'restaurant', nom: 'Café Sandaga', login: 'cafesandaga', email: 'sandaga@matamani.sn', tel: '+221 77 000 01 02', mdp: 'Resto2025!', statut: 'actif', resto: 'cafesandaga' },
  { role: 'restaurant', nom: 'Ngor Plage Grill', login: 'ngorplage', email: 'ngorplage@matamani.sn', tel: '+221 77 000 01 03', mdp: 'Resto2025!', statut: 'en_attente', resto: 'ngorplage' },
  { role: 'restaurant', nom: 'Pizza Corniche', login: 'pizzacorniche', email: null, tel: '+221 77 000 01 04', mdp: 'Resto2025!', statut: 'actif', resto: 'pizzacorniche' },
  { role: 'restaurant', nom: 'Dibiterie Médina', login: 'dibiterie', email: null, tel: '+221 77 000 01 05', mdp: 'Resto2025!', statut: 'actif', resto: 'dibiterie' },
  { role: 'client', nom: 'Moussa Diop', login: 'moussa', email: 'moussa@matamani.sn', tel: '+221 77 000 02 01', mdp: 'Client2025!', statut: 'actif' },
  { role: 'client', nom: 'Awa Ndiaye', login: 'awa', email: null, tel: '+221 76 000 02 02', mdp: 'Client2025!', statut: 'actif' },
  { role: 'livreur', nom: 'Ibrahima Fall', login: 'ibrahima', email: 'ibrahima@matamani.sn', tel: '+221 77 000 03 01', mdp: 'Livreur2025!', statut: 'actif', equipe: 'teranga', profil: { vehicule: 'moto', immat: 'DK-1234-AB', presence: 'en_ligne', note: 4.8, total: 45 } },
  { role: 'livreur', nom: 'Cheikh Sarr', login: 'cheikh', email: null, tel: '+221 78 000 03 02', mdp: 'Livreur2025!', statut: 'actif', equipe: 'teranga', profil: { vehicule: 'moto', immat: 'DK-5678-BC', presence: 'hors_ligne', note: 4.5, total: 28 } },
  { role: 'livreur', nom: 'Mamadou Ba', login: 'mamadou', email: null, tel: '+221 77 000 05 01', mdp: 'Livreur2025!', statut: 'actif', entreprise: ENTREPRISE.nom, provisoire: false, profil: { vehicule: 'moto', immat: 'DK-9012-CD', presence: 'en_ligne', note: 4.6, total: 12, verification: 'verifie', matricule: 'DEL-0032' } },
  { role: 'livreur', nom: 'Ousmane Gueye', login: 'ousmane', email: null, tel: '+221 77 000 05 02', mdp: 'Provisoire2026', statut: 'actif', entreprise: ENTREPRISE.nom, provisoire: true, profil: { vehicule: 'moto', immat: null, presence: 'hors_ligne', note: 0, total: 0, verification: 'a_completer', matricule: null } },
  { role: 'serveur', nom: 'Fatou Sow', login: 'fatou', email: 'fatou@matamani.sn', tel: '+221 77 000 04 01', mdp: 'Serveur2025!', statut: 'actif', equipe: 'teranga' },
];

const log = (...a) => console.log(...a);

(async () => {
  if (process.env.NODE_ENV === 'production' && !FORCER) {
    console.error('Refusé : NODE_ENV=production. Ajoutez --forcer si c\'est voulu.');
    process.exit(1);
  }

  // Les comptes de démonstration ont des mots de passe connus : jamais en production
  if (process.env.NODE_ENV === 'production' && !process.argv.includes('--production')) {
    console.error('Arrêt : ce script crée des comptes de démonstration aux mots de passe publics. Ne l\'utilisez pas en production.');
    process.exit(1);
  }

  const conn = db;

  // La structure est toujours mise à niveau avant de créer les comptes
  await migrate(conn);

  log(APERCU ? '\nAPERCU (aucune écriture)\n' : '\nMise à jour des comptes de démonstration\n');

  const idResto = {};
  const idsDemo = new Set();   // identifiants internes des comptes de démonstration
  const conflits = [];
  let crees = 0;
  let maj = 0;

  for (const c of COMPTES) {
    const [trouves] = await conn.query(
      'SELECT id, nom_utilisateur, email FROM utilisateurs WHERE nom_utilisateur = ? OR (?::text IS NOT NULL AND email = ?)',
      [c.login, c.email, c.email]
    );
    if (trouves.length > 1) {
      conflits.push(`${c.login} : ${trouves.length} comptes correspondent (ids ${trouves.map((t) => t.id).join(', ')}), ignoré`);
      continue;
    }
    const existant = trouves[0];
    const hash = bcrypt.hashSync(c.mdp, 12);
    let uid = existant ? existant.id : null;

    log(`${existant ? 'mise à jour' : 'création   '}  ${c.role.padEnd(10)} ${c.login}${existant ? `  (id ${existant.id}, ancien identifiant : ${existant.nom_utilisateur})` : ''}`);

    if (!APERCU) {
      if (existant) {
        await conn.query(
          `UPDATE utilisateurs SET role = ?, nom = ?, nom_utilisateur = ?, email = ?, telephone = ?,
             mot_de_passe = ?, statut = ?, telephone_verifie = 1, token_version = token_version + 1 WHERE id = ?`,
          [c.role, c.nom, c.login, c.email, c.tel, hash, c.statut, uid]
        );
        maj++;
      } else {
        const [r] = await conn.query(
          `INSERT INTO utilisateurs (role, nom, nom_utilisateur, email, telephone, mot_de_passe, statut)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [c.role, c.nom, c.login, c.email, c.tel, hash, c.statut]
        );
        uid = r.insertId;
        crees++;
      }
      // Remise à zéro d'un éventuel verrouillage lié à des tentatives échouées
      await conn.query(
        "UPDATE utilisateurs SET tentatives_echouees = 0, verrouille_jusqu = NULL WHERE id = ?",
        [uid]
      );
    }
    if (uid) idsDemo.add(uid);

    // Restaurant du propriétaire
    if (c.role === 'restaurant' && !APERCU) {
      const R = RESTAURANTS[c.resto];
      const [rs] = await conn.query('SELECT id FROM restaurants WHERE proprietaire_id = ? OR nom = ? LIMIT 1', [uid, R.nom]);
      let rid;
      if (rs.length) {
        rid = rs[0].id;
        await conn.query(
          `UPDATE restaurants SET proprietaire_id = ?, nom = ?, description = ?, adresse = ?, telephone = ?, email = ?,
             statut = ?, abonnement = ?, latitude = ?, longitude = ? WHERE id = ?`,
          [uid, R.nom, R.description, R.adresse, R.telephone, R.email, R.statut, R.abonnement, R.lat, R.lng, rid]
        );
      } else {
        const [ins] = await conn.query(
          `INSERT INTO restaurants (proprietaire_id, nom, description, adresse, telephone, email, statut, abonnement, latitude, longitude)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [uid, R.nom, R.description, R.adresse, R.telephone, R.email, R.statut, R.abonnement, R.lat, R.lng]
        );
        rid = ins.insertId;
      }
      idResto[c.resto] = rid;
      await conn.query('UPDATE utilisateurs SET restaurant_id = ? WHERE id = ?', [rid, uid]);
    }

    // Équipe (livreurs, serveurs) rattachée à son restaurant
    if (c.equipe && !APERCU) {
      await conn.query('UPDATE utilisateurs SET restaurant_id = ? WHERE id = ?', [idResto[c.equipe], uid]);
    }

    // Livreur d'une entreprise de livraison partenaire : l'entreprise est créée au besoin
    if (c.entreprise && !APERCU) {
      let [[ent]] = await conn.query('SELECT id FROM entreprises_livraison WHERE nom = ?', [c.entreprise]);
      if (!ent) {
        const [ins] = await conn.query(
          'INSERT INTO entreprises_livraison (nom, telephone, email, adresse) VALUES (?, ?, ?, ?)',
          [c.entreprise, ENTREPRISE.telephone, ENTREPRISE.email, ENTREPRISE.adresse]
        );
        ent = { id: ins.insertId };
      }
      await conn.query('UPDATE utilisateurs SET entreprise_id = ?, restaurant_id = NULL, mdp_provisoire = ? WHERE id = ?',
        [ent.id, c.provisoire ? 1 : 0, uid]);
    }

    // Profil livreur
    if (c.role === 'livreur' && !APERCU) {
      const p = c.profil;
      await conn.query(
        `INSERT INTO livreurs_profil (utilisateur_id, vehicule, immatriculation, statut_presence, note_moyenne, total_livraisons)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (utilisateur_id) DO UPDATE SET vehicule = EXCLUDED.vehicule, immatriculation = EXCLUDED.immatriculation,
           statut_presence = EXCLUDED.statut_presence`,
        [uid, p.vehicule, p.immat, p.presence, p.note, p.total]
      );
      if (p.verification) {
        await conn.query(
          "UPDATE livreurs_profil SET verification = ?, matricule = ?, verifie_at = CASE WHEN ?::text = 'verifie' THEN LOCALTIMESTAMP ELSE NULL END WHERE utilisateur_id = ?",
          [p.verification, p.matricule, p.verification, uid]
        );
      }
    }
  }

  // Information : comptes de test restants qui ne sont pas dans la liste actuelle
  const [anciens] = await conn.query(
    "SELECT id, role, nom_utilisateur, email FROM utilisateurs WHERE email LIKE '%@matamani.km' OR email LIKE '%@matamani.sn'"
  );
  const restants = anciens.filter((u) => !idsDemo.has(u.id));
  const [tous] = await conn.query('SELECT id FROM utilisateurs');
  const autres = tous.filter((u) => !idsDemo.has(u.id)).length;

  log('\n--------------------------------------------------');
  if (!APERCU) log(`${maj} compte(s) mis à jour, ${crees} créé(s).`);
  log(`${autres} autre(s) compte(s) présent(s) dans la base : non modifiés.`);
  if (restants.length) {
    log('\nAnciens comptes de démonstration hors liste actuelle (conservés, à supprimer à la main si besoin) :');
    restants.forEach((u) => log(`  id ${u.id}  ${u.role}  ${u.nom_utilisateur}  ${u.email}`));
  }
  if (conflits.length) {
    log('\nConflits à traiter à la main :');
    conflits.forEach((m) => log('  ' + m));
  }
  if (APERCU) log('\nPour appliquer : npm run db:demo');
  else log('\nConnexion restaurant : teranga / Resto2025!');

  await db.end();
})().catch((e) => {
  console.error('Erreur :', e.message);
  process.exit(1);
});
