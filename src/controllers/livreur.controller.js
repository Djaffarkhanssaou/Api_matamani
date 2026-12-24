const fs  = require('fs');
const path = require('path');
const db  = require('../config/database');
const ws  = require('../websocket/ws_server');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');
const distance = require('../utils/distance');
const { chargerCommande, notifierChangement, SANS_LIVREUR_PROPRE } = require('./commandes.controller');

exports.profil = async (req, res) => {
  try {
    const [[data]] = await db.query(
      `SELECT u.id, u.nom, u.nom_utilisateur, u.email, u.telephone, u.avatar, u.statut, u.restaurant_id, u.entreprise_id,
              r.nom AS restaurant_nom, e.nom AS entreprise_nom, lp.vehicule, lp.immatriculation, lp.statut_presence, lp.note_moyenne,
              lp.total_livraisons, lp.gains_totaux,
              lp.matricule, lp.verification, lp.motif_refus, lp.document_id, lp.photo_plaque, lp.photo_vehicule
         FROM utilisateurs u
         LEFT JOIN livreurs_profil lp ON lp.utilisateur_id = u.id
         LEFT JOIN restaurants r ON r.id = u.restaurant_id
         LEFT JOIN entreprises_livraison e ON e.id = u.entreprise_id
        WHERE u.id = ?`,
      [req.user.id]
    );
    if (!data) return err(res, 'Profil introuvable', 404);
    // Les noms des fichiers privés ne sont pas renvoyés : seulement s'ils ont été fournis
    const { document_id, photo_plaque, photo_vehicule, ...profil } = data;
    return ok(res, { ...profil, docs_fournis: { piece: !!document_id, plaque: !!photo_plaque, vehicule: !!photo_vehicule } });
  } catch (e) { return fail(res, e); }
};

exports.changerPresence = async (req, res) => {
  try {
    const { statut_presence } = req.body;
    if (!['en_ligne', 'hors_ligne'].includes(statut_presence)) return err(res, 'Statut invalide', 400);
    await db.query('UPDATE livreurs_profil SET statut_presence = ? WHERE utilisateur_id = ?', [statut_presence, req.user.id]);
    return ok(res, { statut_presence }, statut_presence === 'en_ligne' ? 'Vous êtes en ligne' : 'Vous êtes hors ligne');
  } catch (e) { return fail(res, e); }
};

exports.gains = async (req, res) => {
  try {
    const filtres = {
      jour: 'AND DATE(c.updated_at) = CURRENT_DATE',
      semaine: "AND c.updated_at >= LOCALTIMESTAMP - INTERVAL '7 days'",
      mois: "AND c.updated_at >= LOCALTIMESTAMP - INTERVAL '30 days'",
    };
    const filtre = filtres[req.query.periode] || '';
    const [historique] = await db.query(
      `SELECT DATE(c.updated_at) AS date, COUNT(*) AS livraisons, COALESCE(SUM(c.frais_livraison), 0) AS gains
         FROM commandes c
        WHERE c.livreur_id = ? AND c.statut = 'livree' ${filtre}
        GROUP BY DATE(c.updated_at) ORDER BY date DESC LIMIT 30`,
      [req.user.id]
    );
    const [[totaux]] = await db.query(
      `SELECT COUNT(*) AS total_livraisons, COALESCE(SUM(frais_livraison), 0) AS gains_base
         FROM commandes c WHERE livreur_id = ? AND statut = 'livree' ${filtre}`,
      [req.user.id]
    );
    const [[profil]] = await db.query('SELECT note_moyenne, gains_totaux FROM livreurs_profil WHERE utilisateur_id = ?', [req.user.id]);
    return ok(res, {
      total_livraisons: Number(totaux.total_livraisons), gains_base: Number(totaux.gains_base),
      note_moyenne: profil?.note_moyenne || 0, gains_totaux: profil?.gains_totaux || 0,
      historique: historique.map(h => ({ ...h, livraisons: Number(h.livraisons), gains: Number(h.gains) })),
    });
  } catch (e) { return fail(res, e); }
};

exports.accepterLivraison = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    if (!id) return err(res, 'Livraison introuvable', 404);
    // Mise à jour conditionnelle : si deux livreurs acceptent en même temps, un seul l'obtient.
    // Livreur d'un restaurant : seulement les livraisons de ce restaurant.
    // Livreur partenaire : seulement celles des restaurants sans livreur propre.
    const partenaire = !!req.user.entreprise_id;
    if (!partenaire && !req.user.restaurant_id) return err(res, 'Aucun restaurant ou entreprise rattaché à votre compte', 403);
    if (partenaire && !req.user.livreur_verifie)
      return err(res, 'Votre compte doit être vérifié par MATAMANI avant de prendre des commandes', 403);
    const portee = partenaire ? SANS_LIVREUR_PROPRE : 'c.restaurant_id = ?';
    const [result] = await db.query(
      `UPDATE commandes c SET livreur_id = ?, statut = 'en_route'
        WHERE c.id = ? AND ${portee} AND c.type = 'livraison' AND c.livreur_id IS NULL
          AND c.statut = 'confirmee'`,
      partenaire ? [req.user.id, id] : [req.user.id, id, req.user.restaurant_id]
    );
    if (!result.affectedRows) return err(res, 'Cette livraison a déjà été prise ou n\'est plus disponible', 409);

    const commande = await chargerCommande(id);
    await ws.creerNotification({
      destinataireId: commande.client_id, restaurantId: commande.restaurant_id, type: 'statut_commande',
      titre: 'Votre commande est en route',
      message: `${commande.livreur_nom} livre votre commande #${commande.id}. Tél. : ${commande.livreur_telephone}`,
      refId: commande.id, refType: 'commande',
    });
    await ws.notifierProprietaireRestaurant(commande.restaurant_id, {
      type: 'statut_commande', titre: `Commande #${id} prise par un livreur`,
      message: `${commande.livreur_nom} (${commande.livreur_telephone}) vient la chercher pour la livrer.`, refId: id, refType: 'commande',
    });
    const evenement = { type: 'COMMANDE_STATUT_UPDATE', commande_id: id, statut: 'en_route',
      livreur_nom: commande.livreur_nom, livreur_telephone: commande.livreur_telephone, livreur_avatar: commande.livreur_avatar,
      livreur_entreprise: commande.livreur_entreprise };
    ws.sendToUser(commande.client_id, evenement);
    ws.sendToRestaurant(commande.restaurant_id, ['restaurant'], evenement);
    const prise = { type: 'LIVRAISON_PRISE', commande_id: id, livreur_id: req.user.id };
    ws.sendToRestaurant(commande.restaurant_id, ['livreur'], prise);
    await ws.sendToPartenaires(prise);
    return ok(res, { commande }, 'Livraison acceptée');
  } catch (e) { return fail(res, e); }
};

exports.marquerLivree = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    const [[commande]] = id
      ? await db.query("SELECT * FROM commandes WHERE id = ? AND livreur_id = ? AND statut = 'en_route'", [id, req.user.id])
      : [[null]];
    if (!commande) return err(res, 'Livraison introuvable ou déjà terminée', 404);

    const [result] = await db.query("UPDATE commandes SET statut = 'livree' WHERE id = ? AND statut = 'en_route' AND livreur_id = ?", [id, req.user.id]);
    if (!result.affectedRows) return err(res, 'Livraison déjà terminée', 409);
    await db.query(
      'UPDATE livreurs_profil SET total_livraisons = total_livraisons + 1, gains_totaux = gains_totaux + ? WHERE utilisateur_id = ?',
      [commande.frais_livraison, req.user.id]
    );
    await notifierChangement(commande, 'livree');
    await ws.notifierProprietaireRestaurant(commande.restaurant_id, {
      type: 'statut_commande', titre: 'Livraison terminée',
      message: `La commande #${id} a été remise au client par ${req.user.nom}.`, refId: id, refType: 'commande',
    });
    return ok(res, { gains: commande.frais_livraison, montant: commande.montant_total }, 'Livraison terminée');
  } catch (e) { return fail(res, e); }
};

// ── Arrivée chez le client ───────────────────────────────────────────────────
// Rayons en mètres, assez larges pour l'imprécision du GPS en ville
const RAYON_ARRIVEE = parseInt(process.env.RAYON_ARRIVEE, 10) || 100;
const RAYON_RESTAURANT = 150;

// Une seule alerte par livraison, même si deux positions arrivent en même temps
async function signalerArrivee(commande, livreur) {
  const [r] = await db.query(
    "UPDATE commandes SET arrivee_at = LOCALTIMESTAMP WHERE id = ? AND livreur_id = ? AND statut = 'en_route' AND arrivee_at IS NULL",
    [commande.id, livreur.id]
  );
  if (!r.affectedRows) return false;
  ws.sendToUser(commande.client_id, { type: 'LIVREUR_ARRIVE', commande_id: commande.id, arrivee_at: new Date().toISOString() });
  await ws.creerNotification({
    destinataireId: commande.client_id, restaurantId: commande.restaurant_id, type: 'livreur_arrive',
    titre: 'Votre livreur est arrivé', message: `${livreur.nom} est à votre adresse avec la commande #${commande.id}.`,
    refId: commande.id, refType: 'commande',
  });
  return true;
}

async function detecterArrivee(c, lat, lng, livreur) {
  if (c.arrivee_at || c.latitude === null || c.longitude === null) return false;
  const versClient = distance(lat, lng, c.latitude, c.longitude);
  if (c.resto_latitude !== null && c.resto_longitude !== null) {
    // Client voisin du restaurant : le GPS ne peut pas les distinguer, le livreur prévient avec le bouton
    if (distance(c.resto_latitude, c.resto_longitude, c.latitude, c.longitude) < RAYON_RESTAURANT + RAYON_ARRIVEE) return false;
    // Tant que le livreur n'est pas passé au restaurant, il n'a pas la commande
    if (!c.recuperee_at) {
      if (distance(lat, lng, c.resto_latitude, c.resto_longitude) <= RAYON_RESTAURANT)
        await db.query("UPDATE commandes SET recuperee_at = LOCALTIMESTAMP WHERE id = ? AND livreur_id = ? AND statut = 'en_route'", [c.id, livreur.id]);
      return false;
    }
  }
  return versClient <= RAYON_ARRIVEE ? signalerArrivee(c, livreur) : false;
}

// Bouton « Je suis arrivé » : utile si le client a saisi son adresse sans partager sa position
exports.arrive = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    const [[commande]] = id
      ? await db.query("SELECT id, client_id, restaurant_id, arrivee_at FROM commandes WHERE id = ? AND livreur_id = ? AND statut = 'en_route'", [id, req.user.id])
      : [[null]];
    if (!commande) return err(res, 'Livraison introuvable ou déjà terminée', 404);
    const nouvelle = await signalerArrivee(commande, req.user);
    return ok(res, { arrivee: true }, nouvelle ? 'Le client est prévenu de votre arrivée' : 'Le client a déjà été prévenu');
  } catch (e) { return fail(res, e); }
};

// Position du livreur pendant ses livraisons : le client la voit sur sa carte de suivi
exports.position = async (req, res) => {
  try {
    const lat = v.latitude(req.body.latitude);
    const lng = v.longitude(req.body.longitude);
    if (lat === null || lat === undefined || lng === null || lng === undefined) return err(res, 'Position invalide', 400);

    const [commandes] = await db.query(
      `SELECT c.id, c.client_id, c.restaurant_id, c.latitude, c.longitude, c.recuperee_at, c.arrivee_at,
              r.latitude AS resto_latitude, r.longitude AS resto_longitude
         FROM commandes c JOIN restaurants r ON r.id = c.restaurant_id
        WHERE c.livreur_id = ? AND c.statut = 'en_route'`,
      [req.user.id]
    );
    if (!commandes.length) return ok(res, { suivies: 0 });
    await db.query(
      "UPDATE commandes SET livreur_latitude = ?, livreur_longitude = ?, livreur_position_at = LOCALTIMESTAMP WHERE livreur_id = ? AND statut = 'en_route'",
      [lat, lng, req.user.id]
    );
    commandes.forEach(c => ws.sendToUser(c.client_id, {
      type: 'LIVREUR_POSITION', commande_id: c.id, latitude: lat, longitude: lng, at: new Date().toISOString(),
    }));
    const arrivees = [];
    for (const c of commandes) if (await detecterArrivee(c, lat, lng, req.user)) arrivees.push(c.id);
    return ok(res, { suivies: commandes.length, arrivees });
  } catch (e) { return fail(res, e); }
};

// ── Vérification du livreur d'une entreprise partenaire ──────────────────────
const supprimerPrive = (nom) => { if (nom) fs.unlink(path.join(require('../middleware/upload').DOSSIER_PRIVE, path.basename(nom)), () => {}); };
const nettoyerEnvoi = (req) => Object.values(req.files || {}).flat().forEach(f => fs.unlink(f.path, () => {}));

// Le livreur envoie son matricule, sa plaque, son véhicule et les trois documents ; l'administration les contrôle
exports.soumettreVerification = async (req, res) => {
  try {
    if (!req.user.entreprise_id) { nettoyerEnvoi(req); return err(res, 'Réservé aux livreurs des entreprises partenaires', 403); }
    const [[profil]] = await db.query('SELECT * FROM livreurs_profil WHERE utilisateur_id = ?', [req.user.id]);
    if (!profil) { nettoyerEnvoi(req); return err(res, 'Profil livreur introuvable', 404); }
    if (profil.verification === 'verifie') {
      nettoyerEnvoi(req);
      return err(res, 'Votre compte est déjà vérifié. Contactez MATAMANI pour modifier ces informations.', 400);
    }
    const matricule = v.texte(req.body.matricule, 50);
    const immatriculation = v.texte(req.body.immatriculation, 50).toUpperCase();
    const vehicule = req.body.vehicule;
    if (matricule.length < 3) { nettoyerEnvoi(req); return err(res, 'Le numéro de matricule est requis', 400); }
    if (immatriculation.length < 3) { nettoyerEnvoi(req); return err(res, "La plaque d'immatriculation est requise", 400); }
    if (!['moto', 'velo', 'voiture', 'tricycle'].includes(vehicule)) { nettoyerEnvoi(req); return err(res, 'Type de véhicule invalide', 400); }

    const f = req.files || {};
    const piece    = f.piece?.[0]?.filename    || profil.document_id;
    const plaque   = f.plaque?.[0]?.filename   || profil.photo_plaque;
    const vehPhoto = f.vehicule?.[0]?.filename || profil.photo_vehicule;
    if (!piece || !plaque || !vehPhoto) {
      nettoyerEnvoi(req);
      return err(res, 'Les trois documents sont obligatoires : pièce de matricule, photo de la plaque et photo du véhicule', 400);
    }
    // Les anciens fichiers remplacés sont supprimés
    if (f.piece)    supprimerPrive(profil.document_id);
    if (f.plaque)   supprimerPrive(profil.photo_plaque);
    if (f.vehicule) supprimerPrive(profil.photo_vehicule);

    await db.query(
      `UPDATE livreurs_profil SET matricule = ?, immatriculation = ?, vehicule = ?, document_id = ?, photo_plaque = ?,
              photo_vehicule = ?, verification = 'en_attente', motif_refus = NULL WHERE utilisateur_id = ?`,
      [matricule, immatriculation, vehicule, piece, plaque, vehPhoto, req.user.id]
    );
    const [admins] = await db.query("SELECT id FROM utilisateurs WHERE role = 'admin' AND statut = 'actif'");
    await Promise.all(admins.map(a => ws.creerNotification({
      destinataireId: a.id, type: 'validation_compte', titre: 'Livreur à vérifier',
      message: `${req.user.nom} (entreprise partenaire) a envoyé ses documents`, refId: req.user.id, refType: 'utilisateur',
    })));
    return ok(res, { verification: 'en_attente' }, 'Documents envoyés. MATAMANI va les vérifier.');
  } catch (e) { nettoyerEnvoi(req); return fail(res, e); }
};
