const db  = require('../config/database');
const ws  = require('../websocket/ws_server');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');

const TYPES   = ['table', 'salle', 'evenement'];
const STATUTS = ['en_attente', 'confirmee', 'terminee', 'annulee'];

// Étapes possibles : une réservation annulée ou terminée ne se rouvre pas
const ETAPES = { en_attente: ['confirmee', 'annulee'], confirmee: ['terminee', 'annulee'] };

// Une réservation confirmée occupe-t-elle déjà cette table pendant ce créneau ?
async function tablePrise(conn, { table_id, date, heure, duree }) {
  const [[prise]] = await conn.query(
    `SELECT id FROM reservations
      WHERE table_id = ? AND statut = 'confirmee'
        AND (date + heure) < (?::date + ?::time + ?::int * INTERVAL '1 minute')
        AND (date + heure + duree * INTERVAL '1 minute') > (?::date + ?::time) LIMIT 1`,
    [table_id, date, heure, duree, date, heure]
  );
  return !!prise;
}

exports.creer = async (req, res) => {
  try {
    const restaurantId = v.entierPositif(req.body.restaurant_id);
    const { type, date, heure } = req.body;
    const personnes = v.entierPositif(req.body.personnes);
    if (!restaurantId || !TYPES.includes(type) || !personnes || personnes > 1000)
      return err(res, 'Informations de réservation incomplètes', 400);
    if (!v.dateValide(date) || !v.heureValide(heure)) return err(res, 'Date ou heure invalide', 400);
    // Le Sénégal est à l'heure UTC toute l'année
    if (new Date(`${date}T${String(heure).slice(0, 5)}:00Z`) < new Date()) return err(res, 'Ce créneau est déjà passé', 400);

    const [[restaurant]] = await db.query("SELECT id, nom FROM restaurants WHERE id = ? AND statut = 'actif'", [restaurantId]);
    if (!restaurant) return err(res, 'Restaurant introuvable', 404);

    let tableId = null, lieu = v.texte(req.body.salle_nom, 100) || null;
    if (req.body.table_id) {
      tableId = v.entierPositif(req.body.table_id);
      const [[table]] = await db.query('SELECT id, numero, capacite FROM tables_restaurant WHERE id = ? AND restaurant_id = ?', [tableId, restaurantId]);
      if (!table) return err(res, 'Table introuvable', 400);
      if (personnes > table.capacite) return err(res, `${table.numero} a ${table.capacite} places. Choisissez une table plus grande.`, 400);
      lieu = table.numero;
    }
    const duree = Math.min(Math.max(v.entier(req.body.duree, 120), 30), 24 * 60);
    if (tableId && await tablePrise(db, { table_id: tableId, date, heure, duree }))
      return err(res, 'Cette table est déjà réservée à cette heure. Choisissez une autre table ou une autre heure.', 409);
    const note = v.texte(req.body.note, 500) || null;

    const [[client]] = await db.query('SELECT nom, telephone FROM utilisateurs WHERE id = ?', [req.user.id]);
    const [result] = await db.query(
      'INSERT INTO reservations (restaurant_id, client_id, type, table_id, salle_nom, personnes, date, heure, duree, statut, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, \'en_attente\', ?)',
      [restaurantId, req.user.id, type, tableId, lieu, personnes, date, heure, duree, note]
    );
    const resaId = result.insertId;
    const typeLabel = { table: 'Réservation de table', salle: 'Réservation de salle', evenement: 'Événement' }[type];
    const typeNotif = { table: 'reservation_table', salle: 'reservation_salle', evenement: 'evenement' }[type];
    const message = `${lieu || 'Lieu à définir'} · ${client.nom} (${client.telephone}) · ${personnes} pers. · ${date} ${String(heure).slice(0, 5)}`;

    await ws.notifierServeursRestaurant(restaurantId, { type: typeNotif, titre: `${typeLabel} · En attente`, message, refId: resaId, refType: 'reservation' });
    await ws.notifierProprietaireRestaurant(restaurantId, { type: typeNotif, titre: `${typeLabel} · En attente`, message, refId: resaId, refType: 'reservation' });
    ws.sendToRestaurant(restaurantId, ['restaurant', 'serveur'], {
      type: 'NEW_RESERVATION',
      reservation: { id: resaId, type, salle_nom: lieu, personnes, date, heure, statut: 'en_attente', client_nom: client.nom, client_telephone: client.telephone, note },
    });
    return ok(res, { id: resaId, statut: 'en_attente' }, 'Réservation envoyée', 201);
  } catch (e) { return fail(res, e); }
};

exports.mesReservations = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT res.*, r.nom AS restaurant_nom, r.logo AS restaurant_logo, r.telephone AS restaurant_telephone
         FROM reservations res JOIN restaurants r ON r.id = res.restaurant_id
        WHERE res.client_id = ? ORDER BY res.date DESC, res.heure DESC LIMIT 100`,
      [req.user.id]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.reservationsRestaurant = async (req, res) => {
  try {
    const { statut, type } = req.query;
    let sql = `SELECT res.*, u.nom AS client_nom, u.telephone AS client_telephone, u.avatar AS client_avatar
                 FROM reservations res JOIN utilisateurs u ON u.id = res.client_id WHERE res.restaurant_id = ?`;
    const params = [req.user.restaurant_id];
    if (STATUTS.includes(statut)) { sql += ' AND res.statut = ?'; params.push(statut); }
    if (TYPES.includes(type))     { sql += ' AND res.type = ?';   params.push(type); }
    sql += ' ORDER BY res.date DESC, res.heure ASC LIMIT ?';
    params.push(Math.min(v.entierPositif(req.query.limit) || 200, 500));
    const [rows] = await db.query(sql, params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.changerStatut = async (req, res) => {
  try {
    const { statut } = req.body;
    if (!STATUTS.includes(statut)) return err(res, 'Statut invalide', 400);
    const [[resa]] = await db.query('SELECT * FROM reservations WHERE id = ?', [v.entierPositif(req.params.id)]);
    if (!resa) return err(res, 'Réservation introuvable', 404);
    if (req.user.role !== 'admin' && req.user.restaurant_id != resa.restaurant_id) return err(res, 'Réservation introuvable', 404);

    if (!(ETAPES[resa.statut] || []).includes(statut))
      return err(res, 'Cette réservation ne peut pas passer à ce statut. Actualisez la page.', 409);

    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      if (statut === 'confirmee' && resa.table_id) {
        // La table est bloquée le temps du contrôle : deux confirmations simultanées ne passent pas
        await conn.query('SELECT id FROM tables_restaurant WHERE id = ? FOR UPDATE', [resa.table_id]);
        if (await tablePrise(conn, resa)) {
          await conn.rollback();
          return err(res, 'Cette table a déjà une réservation confirmée sur ce créneau', 409);
        }
      }
      const [r] = await conn.query('UPDATE reservations SET statut = ? WHERE id = ? AND statut = ?', [statut, resa.id, resa.statut]);
      await conn.commit();
      if (!r.affectedRows) return err(res, 'Cette réservation vient de changer. Actualisez la page.', 409);
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
    const messages = {
      confirmee: 'Votre réservation a été confirmée !',
      annulee: 'Votre réservation a été annulée par le restaurant.',
      terminee: 'Merci de votre visite !',
      en_attente: 'Votre réservation est en attente.',
    };
    await ws.creerNotification({
      destinataireId: resa.client_id, restaurantId: resa.restaurant_id, type: 'statut_commande',
      titre: 'Réservation mise à jour', message: messages[statut], refId: resa.id, refType: 'reservation',
    });
    ws.sendToUser(resa.client_id, { type: 'RESERVATION_STATUT_UPDATE', reservation_id: resa.id, statut });
    ws.sendToRestaurant(resa.restaurant_id, ['restaurant', 'serveur'], { type: 'RESERVATION_STATUT_UPDATE', reservation_id: resa.id, statut });
    return ok(res, { reservation_id: resa.id, statut }, 'Statut mis à jour');
  } catch (e) { return fail(res, e); }
};

exports.annuler = async (req, res) => {
  try {
    const [[resa]] = await db.query('SELECT * FROM reservations WHERE id = ? AND client_id = ?', [v.entierPositif(req.params.id), req.user.id]);
    if (!resa) return err(res, 'Réservation introuvable', 404);
    if (['terminee', 'annulee'].includes(resa.statut)) return err(res, 'Cette réservation ne peut plus être annulée', 400);
    const [r] = await db.query("UPDATE reservations SET statut = 'annulee' WHERE id = ? AND statut IN ('en_attente','confirmee')", [resa.id]);
    if (!r.affectedRows) return err(res, 'Cette réservation ne peut plus être annulée', 400);
    const avis = {
      type: { table: 'reservation_table', salle: 'reservation_salle', evenement: 'evenement' }[resa.type],
      titre: 'Réservation annulée par le client',
      message: `${req.user.nom} · ${resa.salle_nom || 'Lieu à définir'} · ${resa.personnes} pers. · ${resa.date} ${String(resa.heure).slice(0, 5)}`,
      refId: resa.id, refType: 'reservation',
    };
    await ws.notifierProprietaireRestaurant(resa.restaurant_id, avis);
    await ws.notifierServeursRestaurant(resa.restaurant_id, avis);
    ws.sendToRestaurant(resa.restaurant_id, ['restaurant', 'serveur'], { type: 'RESERVATION_ANNULEE', reservation_id: resa.id });
    return ok(res, {}, 'Réservation annulée');
  } catch (e) { return fail(res, e); }
};
