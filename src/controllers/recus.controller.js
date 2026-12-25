// Reçus : commandes (émis par le restaurant) et paiements encaissés par MATAMANI (publicités, abonnements)
const db = require('../config/database');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');
const { chargerCommande, peutVoir } = require('./commandes.controller');
const { masquerContacts } = require('../services/acces');

const MODES = { especes: 'Espèces', mobile_money: 'Wave / Orange Money', carte: 'Carte bancaire', virement: 'Virement' };
const TYPES = { livraison: 'Livraison', a_emporter: 'À emporter', sur_place: 'Sur place' };
const numero = (prefixe, date, id) => `${prefixe}-${new Date(date).getUTCFullYear()}-${String(id).padStart(6, '0')}`;

exports.commande = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    const brute = id ? await chargerCommande(id) : null;
    if (!brute || !peutVoir(req.user, brute)) return err(res, 'Commande introuvable', 404);
    if (brute.statut === 'annulee') return err(res, 'Cette commande est annulée : elle n\'a pas de reçu', 409);
    const c = masquerContacts(req.user, brute);
    // Terminée : le client a payé. Avant, c'est un bon de commande, pas une preuve de paiement.
    const paye = c.statut === 'livree';
    const lignes = c.items.map((i) => ({ nom: i.nom, quantite: i.quantite, prix: i.prix, total: i.prix * i.quantite }));
    return ok(res, {
      numero: numero(paye ? 'REC' : 'BON', c.created_at, c.id), document: paye ? 'Reçu' : 'Bon de commande', paye,
      emetteur: { nom: c.restaurant_nom, adresse: c.restaurant_adresse, telephone: c.restaurant_telephone, logo: c.restaurant_logo },
      client: { nom: c.client_nom, telephone: c.client_telephone || null, adresse: c.adresse || null },
      date: c.created_at, date_paiement: paye ? c.updated_at : null, commande_id: c.id, type: TYPES[c.type] || c.type,
      table: c.table_numero || null, serveur: c.serveur_nom || null, livreur: c.livreur_nom || null, lignes,
      sous_total: lignes.reduce((s, l) => s + l.total, 0), reduction: c.reduction || 0, frais_livraison: c.frais_livraison || 0,
      total: c.montant_total, mode: MODES[c.mode_paiement] || c.mode_paiement,
    });
  } catch (e) { return fail(res, e); }
};

const SQL = `SELECT p.id, p.type, p.restaurant_id, p.payeur, p.ref_id, p.libelle, p.montant, p.mode, p.created_at,
    r.nom AS restaurant_nom, r.adresse AS restaurant_adresse, r.telephone AS restaurant_telephone, u.nom AS encaisse_par_nom
  FROM paiements p LEFT JOIN restaurants r ON r.id = p.restaurant_id LEFT JOIN utilisateurs u ON u.id = p.encaisse_par`;
const versLigne = (p) => ({ ...p, numero: numero('MTM', p.created_at, p.id), mode: MODES[p.mode] || p.mode });

exports.paiements = async (req, res) => {
  try {
    const resto = req.user.role === 'admin' ? null : req.user.restaurant_id;
    // L'abonnement ne concerne que le propriétaire : le gérant voit les publicités
    const limite = req.user.role === 'personnel' ? "AND p.type = 'publicite'" : '';
    const [rows] = await db.query(`${SQL} ${resto ? `WHERE p.restaurant_id = ? ${limite}` : ''} ORDER BY p.created_at DESC LIMIT 500`, resto ? [resto] : []);
    return ok(res, rows.map(versLigne));
  } catch (e) { return fail(res, e); }
};

exports.paiement = async (req, res) => {
  try {
    const [[p]] = await db.query(`${SQL} WHERE p.id = ?`, [v.entierPositif(req.params.id)]);
    if (!p || (req.user.role !== 'admin' && (p.restaurant_id !== req.user.restaurant_id || (req.user.role === 'personnel' && p.type !== 'publicite')))) return err(res, 'Reçu introuvable', 404);
    const l = versLigne(p);
    return ok(res, {
      numero: l.numero, document: 'Reçu', paye: true, emetteur: { nom: 'MATAMANI', adresse: 'Dakar, Sénégal' },
      client: { nom: l.payeur, telephone: l.restaurant_telephone, adresse: l.restaurant_adresse }, date: l.created_at, date_paiement: l.created_at,
      type: l.type === 'publicite' ? 'Publicité' : 'Abonnement', lignes: [{ nom: l.libelle, quantite: 1, prix: l.montant, total: l.montant }],
      sous_total: l.montant, reduction: 0, frais_livraison: 0, total: l.montant, mode: l.mode, encaisse_par: req.user.role === 'admin' ? l.encaisse_par_nom : null,
    });
  } catch (e) { return fail(res, e); }
};
