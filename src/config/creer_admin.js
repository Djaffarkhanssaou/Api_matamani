/**
 * Crée (ou réinitialise) le compte administrateur réel, en production comme en développement.
 *
 *   npm run admin:creer -- --login admin --nom "Administrateur MATAMANI" --telephone "77 123 45 67" [--email admin@exemple.sn]
 *
 * Le mot de passe est demandé au clavier (ou lu dans ADMIN_MOT_DE_PASSE) : il n'apparaît
 * ni dans l'historique du terminal ni dans les journaux.
 */
const bcrypt = require('bcryptjs');
const readline = require('readline');
require('dotenv').config();
const db = require('./database');
const { migrate } = require('./migrate');
const v = require('../utils/validation');

const arg = (nom) => {
  const i = process.argv.indexOf(`--${nom}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

function demanderMotDePasse(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); else rl.output.write('*'); };
    rl.question(question, (r) => { rl.close(); process.stdout.write('\n'); resolve(r); });
  });
}

(async () => {
  const login = v.nomUtilisateur(arg('login') || 'admin');
  const nom = v.texte(arg('nom') || 'Administrateur MATAMANI', 100);
  const telephone = v.telephone(arg('telephone') || '');
  const email = (arg('email') || '').toLowerCase() || null;

  if (!v.nomUtilisateurValide(login)) throw new Error("Nom d'utilisateur invalide (3 à 30 caractères : a-z 0-9 . _ -)");
  if (!v.telephoneValide(telephone)) throw new Error('--telephone : ' + v.MESSAGE_TEL);
  if (email && !v.emailValide(email)) throw new Error('--email invalide');

  let mdp = process.env.ADMIN_MOT_DE_PASSE;
  if (!mdp) {
    mdp = await demanderMotDePasse('Mot de passe administrateur : ');
    const confirmation = await demanderMotDePasse('Confirmez le mot de passe : ');
    if (mdp !== confirmation) throw new Error('Les mots de passe ne correspondent pas');
  }
  if (!v.motDePasseValide(mdp) || mdp.length < 12)
    throw new Error('Mot de passe administrateur : 12 caractères minimum, dont une lettre et un chiffre');

  await migrate(db);
  const hash = await bcrypt.hash(mdp, 12);
  const [[existant]] = await db.query('SELECT id, role FROM utilisateurs WHERE nom_utilisateur = ?', [login]);
  if (existant && existant.role !== 'admin') throw new Error(`Le nom d'utilisateur ${login} appartient déjà à un compte ${existant.role}`);

  if (existant) {
    await db.query(
      `UPDATE utilisateurs SET nom = ?, telephone = ?, email = ?, mot_de_passe = ?, statut = 'actif', mdp_provisoire = 0,
              tentatives_echouees = 0, verrouille_jusqu = NULL, token_version = token_version + 1 WHERE id = ?`,
      [nom, telephone, email, hash, existant.id]
    );
    console.log(`Compte administrateur « ${login} » mis à jour (sessions précédentes fermées).`);
  } else {
    await db.query(
      "INSERT INTO utilisateurs (role, nom, nom_utilisateur, email, telephone, mot_de_passe, statut) VALUES ('admin', ?, ?, ?, ?, ?, 'actif')",
      [nom, login, email, telephone, hash]
    );
    console.log(`Compte administrateur « ${login} » créé.`);
  }
  await db.end();
})().catch(async (e) => {
  console.error('Erreur :', e.message);
  try { await db.end(); } catch { /* ignoré */ }
  process.exit(1);
});
