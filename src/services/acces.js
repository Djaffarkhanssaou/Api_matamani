// Droits du personnel des restaurants (rôle « personnel »).
// Le propriétaire (rôle « restaurant ») a tous les droits sur son restaurant. Un membre du personnel n'a que ceux
// de son poste. Les comptes du personnel, les paramètres et l'abonnement restent réservés au propriétaire :
// aucun droit ci-dessous n'y donne accès.
const POSTES = {
  gerant: {
    nom: 'Gérant',
    description: "Fait tourner le restaurant : commandes, salle, carte, équipe et ventes. Sans les paramètres ni l'abonnement.",
    droits: ['tableau_bord', 'commandes.voir', 'commandes.gerer', 'commandes.contacts', 'reservations', 'tables', 'tables.gerer',
      'plats.voir', 'plats.disponibilite', 'plats.gerer', 'promotions', 'evenements', 'publicites', 'equipe', 'clients', 'reclamations', 'ventes'],
  },
  receptionniste: {
    nom: 'Réceptionniste',
    description: 'Accueille : commandes, réservations et tables. Voit la carte à jour et signale un plat épuisé, sans changer les prix.',
    droits: ['commandes.voir', 'commandes.gerer', 'commandes.contacts', 'reservations', 'tables', 'plats.voir', 'plats.disponibilite'],
  },
  comptable: {
    nom: 'Comptable',
    description: 'Consulte les ventes et les commandes, sans rien modifier et sans les coordonnées des clients.',
    droits: ['ventes', 'commandes.voir'],
  },
  cuisine: {
    nom: 'Cuisine',
    description: 'Voit les commandes à préparer, signale une commande prête ou un plat épuisé.',
    droits: ['commandes.voir', 'commandes.prete', 'plats.voir', 'plats.disponibilite'],
  },
  carte: {
    nom: 'Responsable de la carte',
    description: 'Ajoute et modifie les plats, les prix, les photos, les promotions et les événements.',
    droits: ['plats.voir', 'plats.disponibilite', 'plats.gerer', 'promotions', 'evenements'],
  },
};

const posteValide = (poste) => typeof poste === 'string' && Object.hasOwn(POSTES, poste);
const nomPoste = (poste) => (posteValide(poste) ? POSTES[poste].nom : null);
const droitsDuPoste = (poste) => (posteValide(poste) ? POSTES[poste].droits : []);

// Vrai si l'utilisateur est le propriétaire, ou un membre du personnel qui possède l'un des droits demandés
const peut = (user, ...droits) =>
  user.role === 'restaurant' || (user.role === 'personnel' && droits.some((d) => (user.droits || []).includes(d)));

// Le téléphone et l'adresse des clients ne sont transmis qu'aux postes qui doivent les joindre
const CONTACTS = ['client_telephone', 'client_avatar', 'adresse', 'latitude', 'longitude', 'livreur_telephone', 'livreur_latitude', 'livreur_longitude', 'serveur_telephone'];
const masquerContacts = (user, commande) => {
  if (user.role !== 'personnel' || peut(user, 'commandes.contacts')) return commande;
  const copie = { ...commande };
  CONTACTS.forEach((c) => { delete copie[c]; });
  return copie;
};

// Messages en direct du restaurant : droits qui permettent de les recevoir
const DROITS_MESSAGES = {
  NEW_COMMANDE: ['commandes.gerer', 'commandes.prete'],
  COMMANDE_STATUT_UPDATE: ['commandes.voir'],
  NEW_RESERVATION: ['reservations'],
  RESERVATION_STATUT_UPDATE: ['reservations'],
  RESERVATION_ANNULEE: ['reservations'],
  NEW_RECLAMATION: ['reclamations'],
  TABLE_STATUT: ['tables'],
};

// Notifications enregistrées, selon ce dont elles parlent
const DROITS_NOTIFICATIONS = {
  commande: ['commandes.gerer', 'commandes.prete'],
  reservation: ['reservations'],
  reclamation: ['reclamations'],
  utilisateur: ['equipe'], // serveur ou livreur à valider
};
const postesAvec = (droits) => Object.keys(POSTES).filter((p) => droits.some((d) => POSTES[p].droits.includes(d)));

module.exports = { POSTES, posteValide, nomPoste, droitsDuPoste, peut, masquerContacts, DROITS_MESSAGES, DROITS_NOTIFICATIONS, postesAvec };
