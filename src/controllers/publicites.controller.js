// Publicités : demandées par les restaurants (ou ajoutées par l'administration pour un annonceur extérieur),
// validées, payées si elles ont un prix, puis diffusées sur l'accueil de l'application pendant leur période.
const db = require('../config/database');
const ws = require('../websocket/ws_server');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');
const { cheminPublic, effacerEnvoi } = require('../middleware/upload');
const { lireTarifs } = require('../services/reglages');

const TYPES = ['Promotion', 'Offre spéciale', 'Nouveauté', 'Événement'];
const MODES = ['especes', 'mobile_money', 'carte', 'virement'];
const DUREE_MAX = 90;
const aujourdhui = () => new Date().toISOString().slice(0, 10);
const jours = (debut, fin) => Math.round((Date.parse(fin) - Date.parse(debut)) / 86400000) + 1;

// Une publicité active dont la date de fin est passée est expirée, même avant la mise à jour de la base
const ETAT = `CASE WHEN p.statut IN ('active','en_pause') AND p.date_fin < CURRENT_DATE THEN 'expiree' ELSE p.statut END`;
const COLONNES = `p.id, p.restaurant_id, p.annonceur, p.type, p.titre, p.description, COALESCE(p.image, (SELECT logo FROM restaurants x WHERE x.id = p.restaurant_id)) AS image, p.lien, p.date_debut, p.date_fin, p.motif_refus,
  p.priorite, p.montant, p.paiement_id, p.created_at, ${ETAT} AS statut,
  (p.montant > 0 AND p.paiement_id IS NULL) AS a_payer,
  COALESCE((SELECT SUM(vues) FROM publicites_jours j WHERE j.publicite_id = p.id), 0) AS vues,
  COALESCE((SELECT SUM(clics) FROM publicites_jours j WHERE j.publicite_id = p.id), 0) AS clics`;
const EN_LIGNE = `p.statut = 'active' AND (p.montant = 0 OR p.paiement_id IS NOT NULL)
  AND (p.date_debut IS NULL OR p.date_debut <= CURRENT_DATE) AND (p.date_fin IS NULL OR p.date_fin >= CURRENT_DATE)
  AND (p.restaurant_id IS NULL OR r.statut = 'actif')`;

// ── Application ───────────────────────────────────────────────────────────
exports.diffusion = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT p.id, p.restaurant_id, p.annonceur, p.type, p.titre, p.description, COALESCE(p.image, r.logo) AS image, p.lien, r.nom AS restaurant_nom
         FROM publicites p LEFT JOIN restaurants r ON r.id = p.restaurant_id
        WHERE ${EN_LIGNE} ORDER BY p.priorite DESC, (COALESCE(r.abonnement, '') = 'premium') DESC, RANDOM() LIMIT 8`);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

// Une vue (ou un clic) par client, par publicité et par heure : les compteurs restent honnêtes
const recents = new Map();
const compter = (champ) => async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    const cle = `${champ}:${req.user.id}:${id}`, maintenant = Date.now();
    if (!id || recents.get(cle) > maintenant - 3600000) return ok(res);
    if (recents.size > 20000) for (const [k, t] of recents) if (t < maintenant - 3600000) recents.delete(k);
    recents.set(cle, maintenant);
    await db.query(
      `INSERT INTO publicites_jours (publicite_id, jour, ${champ})
       SELECT p.id, CURRENT_DATE, 1 FROM publicites p LEFT JOIN restaurants r ON r.id = p.restaurant_id WHERE p.id = ? AND ${EN_LIGNE}
       ON CONFLICT (publicite_id, jour) DO UPDATE SET ${champ} = publicites_jours.${champ} + 1`, [id]);
    return ok(res);
  } catch (e) { return fail(res, e); }
};
exports.vue = compter('vues');
exports.clic = compter('clics');

// ── Lecture et contrôle d'une demande ─────────────────────────────────────
const lireDemande = (corps) => {
  const p = {
    titre: v.texte(corps.titre, 80), description: v.texte(corps.description, 200) || null, annonceur: v.texte(corps.annonceur, 150),
    type: TYPES.includes(corps.type) ? corps.type : 'Promotion', debut: corps.date_debut, fin: corps.date_fin,
  };
  if (p.titre.length < 3 || !p.annonceur) return { erreur: 'Titre et annonceur requis' };
  if (!v.dateValide(p.debut) || !v.dateValide(p.fin)) return { erreur: 'Choisissez la date de début et la date de fin' };
  if (p.debut < aujourdhui()) return { erreur: 'La date de début est déjà passée' };
  if (p.fin < p.debut) return { erreur: 'La date de fin doit suivre la date de début' };
  if (jours(p.debut, p.fin) > DUREE_MAX) return { erreur: `Une publicité dure ${DUREE_MAX} jours au maximum` };
  return p;
};

// ── Restaurant ────────────────────────────────────────────────────────────
exports.mesPublicites = async (req, res) => {
  try {
    const [rows] = await db.query(`SELECT ${COLONNES} FROM publicites p WHERE p.restaurant_id = ? ORDER BY p.created_at DESC`, [req.user.restaurant_id]);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};
exports.tarifs = async (req, res) => {
  try { return ok(res, await lireTarifs()); } catch (e) { return fail(res, e); }
};

exports.creer = async (req, res) => {
  try {
    const p = lireDemande(req.body);
    if (p.erreur) { effacerEnvoi(req); return err(res, p.erreur, 400); }
    const montant = (await lireTarifs()).publicite_jour * jours(p.debut, p.fin);
    const [r] = await db.query(
      `INSERT INTO publicites (restaurant_id, annonceur, type, titre, description, image, statut, date_debut, date_fin, montant)
       VALUES (?, ?, ?, ?, ?, ?, 'en_attente', ?, ?, ?)`,
      [req.user.restaurant_id, p.annonceur, p.type, p.titre, p.description, cheminPublic('restaurants', req.file), p.debut, p.fin, montant]);
    return ok(res, { id: r.insertId, montant }, "Publicité envoyée. L'administration va la valider.", 201);
  } catch (e) { return fail(res, e); }
};

exports.supprimer = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.pubId);
    const [[p]] = id ? await db.query('SELECT id, paiement_id FROM publicites WHERE id = ? AND restaurant_id = ?', [id, req.user.restaurant_id]) : [[null]];
    if (!p) return err(res, 'Publicité introuvable', 404);
    // Déjà payée : elle est retirée de l'application, mais gardée pour les comptes
    if (p.paiement_id) await db.query("UPDATE publicites SET statut = 'expiree' WHERE id = ?", [id]);
    else await db.query('DELETE FROM publicites WHERE id = ?', [id]);
    return ok(res, {}, p.paiement_id ? "Publicité retirée de l'application" : 'Publicité supprimée');
  } catch (e) { return fail(res, e); }
};

// ── Administration ────────────────────────────────────────────────────────
exports.toutes = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT ${COLONNES}, r.nom AS restaurant_nom FROM publicites p LEFT JOIN restaurants r ON r.id = p.restaurant_id
        ORDER BY array_position(ARRAY['en_attente','active','en_pause','expiree','rejetee']::varchar[], (${ETAT})::varchar), p.created_at DESC LIMIT 500`);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.creerParAdmin = async (req, res) => {
  const refuser = (m) => { effacerEnvoi(req); return err(res, m, 400); };
  try {
    const p = lireDemande(req.body);
    if (p.erreur) return refuser(p.erreur);
    const restaurantId = v.entierPositif(req.body.restaurant_id);
    const lien = v.texte(req.body.lien, 300) || null;
    const montant = v.entier(req.body.montant, 0);
    if (montant < 0 || montant > 100000000) return refuser('Montant invalide');
    if (lien && !/^https:\/\/[^\s]+\.[^\s]+$/.test(lien)) return refuser('Le lien doit commencer par https://');
    if (!restaurantId && !req.file) return refuser('Ajoutez une image pour un annonceur extérieur');
    if (restaurantId) {
      const [[r]] = await db.query('SELECT id FROM restaurants WHERE id = ?', [restaurantId]);
      if (!r) return refuser('Restaurant introuvable');
    }
    const [r] = await db.query(
      `INSERT INTO publicites (restaurant_id, annonceur, type, titre, description, image, lien, statut, date_debut, date_fin, montant, priorite)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      [restaurantId, p.annonceur, p.type, p.titre, p.description, cheminPublic('restaurants', req.file), restaurantId ? null : lien, p.debut, p.fin, montant, req.body.priorite ? 1 : 0]);
    return ok(res, { id: r.insertId }, montant ? 'Publicité ajoutée. Elle sera diffusée après le paiement.' : 'Publicité ajoutée', 201);
  } catch (e) { return fail(res, e); }
};

const SUIVANTS = { en_attente: ['active', 'rejetee'], active: ['en_pause', 'rejetee'], en_pause: ['active', 'rejetee'], rejetee: ['active'], expiree: [] };

exports.decider = async (req, res) => {
  try {
    const { statut } = req.body;
    const id = v.entierPositif(req.params.id);
    const [[p]] = id ? await db.query(`SELECT p.*, ${ETAT} AS etat FROM publicites p WHERE p.id = ?`, [id]) : [[null]];
    if (!p) return err(res, 'Publicité introuvable', 404);
    if (p.etat === 'expiree') return err(res, 'Cette publicité est terminée', 409);
    if (!SUIVANTS[p.etat].includes(statut)) return err(res, 'Changement impossible pour cette publicité', 409);
    const motif = v.texte(req.body.motif, 255);
    if (statut === 'rejetee' && motif.length < 3) return err(res, 'Indiquez le motif du refus', 400);
    if (statut === 'active' && p.date_fin && p.date_fin < aujourdhui()) return err(res, 'La période demandée est passée', 409);
    // Le montant proposé (tarif × jours) peut être ajusté tant que rien n'est payé
    let montant = p.montant;
    if (statut === 'active' && !p.paiement_id && req.body.montant !== undefined && req.body.montant !== '') {
      montant = v.entier(req.body.montant, -1);
      if (montant < 0 || montant > 100000000) return err(res, 'Montant invalide', 400);
    }
    const priorite = statut === 'active' && req.body.priorite !== undefined ? (Number(req.body.priorite) ? 1 : 0) : p.priorite;
    await db.query('UPDATE publicites SET statut = ?, motif_refus = ?, montant = ?, priorite = ? WHERE id = ?',
      [statut, statut === 'rejetee' ? motif : null, montant, priorite, id]);
    const attendu = montant > 0 && !p.paiement_id;
    if (p.restaurant_id) {
      await ws.notifierProprietaireRestaurant(p.restaurant_id, {
        type: 'publicite',
        titre: { active: attendu ? 'Publicité acceptée, paiement attendu' : 'Publicité acceptée', rejetee: 'Publicité refusée', en_pause: 'Publicité en pause' }[statut],
        message: statut === 'rejetee' ? `« ${p.titre} » : ${motif}` : attendu ? `« ${p.titre} » sera diffusée après le paiement de ${montant} FCFA.` : `« ${p.titre} »`,
      });
    }
    if (statut === 'rejetee') req.trace = `Motif : ${motif}`;
    return ok(res, {}, { active: attendu ? 'Publicité acceptée, en attente du paiement' : 'Publicité diffusée', rejetee: 'Publicité refusée', en_pause: 'Publicité mise en pause' }[statut]);
  } catch (e) { return fail(res, e); }
};

exports.encaisser = async (req, res) => {
  const id = v.entierPositif(req.params.id);
  const { mode } = req.body;
  if (!MODES.includes(mode)) return err(res, 'Choisissez le mode de paiement', 400);
  const conn = await db.getConnection().catch(() => null);
  if (!conn) return err(res, 'Service indisponible', 503);
  try {
    await conn.beginTransaction();
    // FOR UPDATE : deux clics simultanés ne créent pas deux paiements
    const [[p]] = await conn.query('SELECT * FROM publicites WHERE id = ? FOR UPDATE', [id]);
    const refus = !p ? ['Publicité introuvable', 404] : p.paiement_id ? ['Cette publicité est déjà payée', 409]
      : !(p.montant > 0) ? ['Cette publicité est gratuite', 409] : !['active', 'en_pause'].includes(p.statut) ? ["Acceptez d'abord la publicité", 409] : null;
    if (refus) { await conn.rollback(); return err(res, ...refus); }
    const [r] = await conn.query(
      "INSERT INTO paiements (type, restaurant_id, payeur, ref_id, libelle, montant, mode, encaisse_par) VALUES ('publicite', ?, ?, ?, ?, ?, ?, ?)",
      [p.restaurant_id, p.annonceur, id, `Publicité « ${p.titre} » du ${p.date_debut.split('-').reverse().join('/')} au ${p.date_fin.split('-').reverse().join('/')}`, p.montant, mode, req.user.id]);
    await conn.query('UPDATE publicites SET paiement_id = ? WHERE id = ?', [r.insertId, id]);
    await conn.commit();
    if (p.restaurant_id) await ws.notifierProprietaireRestaurant(p.restaurant_id, {
      type: 'publicite', titre: 'Paiement reçu', message: `« ${p.titre} » : ${p.montant} FCFA. Votre reçu est disponible.`,
    });
    req.trace = `Paiement reçu : ${p.montant} FCFA`;
    return ok(res, { paiement_id: r.insertId }, 'Paiement enregistré, le reçu est disponible');
  } catch (e) { await conn.rollback().catch(() => {}); return fail(res, e); } finally { conn.release(); }
};
exports.MODES = MODES;
