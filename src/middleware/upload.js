const multer = require('multer');
const path   = require('path');
const fs     = require('fs');
const crypto = require('crypto');
const { enregistrer, supprimer, enregistrerPrive, supprimerPrive } = require('../services/fichiers');
const { fail } = require('../utils/response');

const IMAGES    = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
const DOCUMENTS = { ...IMAGES, '.pdf': 'application/pdf' };

// Documents sensibles (matricule, plaque, véhicule) : stockés hors du dossier public /uploads,
// lisibles uniquement par l'administration via l'API
// STOCKAGE_DIR : dossier qui contient uploads/ et uploads_prives/ (disque permanent en production,
// par exemple le disque Render). Par défaut : la racine du projet.
const STOCKAGE = path.resolve(process.env.STOCKAGE_DIR || path.join(__dirname, '../..'));
const DOSSIER_PUBLIC = path.join(STOCKAGE, 'uploads');
const DOSSIER_PRIVE = path.join(STOCKAGE, 'uploads_prives/livreurs');

const makeStorage = (dest) => multer.diskStorage({
  destination: (req, file, cb) => {
    // Le justificatif d'un livreur n'est jamais déposé dans le dossier public
    const dir = file.fieldname === 'document' ? DOSSIER_PRIVE : path.join(DOSSIER_PUBLIC, dest);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  // Nom aléatoire : jamais de nom fourni par le client sur le disque
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${dest}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});

const filtre = (autorises) => (req, file, cb) => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  const mime = autorises[ext];
  // image/jpg est parfois envoyé par certains téléphones
  const mimeRecu = file.mimetype === 'image/jpg' ? 'image/jpeg' : file.mimetype;
  if (mime && (mimeRecu === mime || mimeRecu === 'application/octet-stream')) return cb(null, true);
  const erreur = new Error('Format de fichier non accepté');
  erreur.code = 'FORMAT_FICHIER';
  cb(erreur);
};

const limits = { fileSize: parseInt(process.env.MAX_FILE_SIZE, 10) || 5 * 1024 * 1024, files: 2 };

// Vérifie la signature binaire après l'écriture : un fichier renommé en .jpg est rejeté
const SIGNATURES = [
  { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png',  test: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/gif',  test: (b) => b.slice(0, 4).toString('ascii') === 'GIF8' },
  { mime: 'image/webp', test: (b) => b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP' },
  { mime: 'application/pdf', test: (b) => b.slice(0, 5).toString('ascii') === '%PDF-' },
];

const contenuValide = (fichier) => {
  try {
    const fd = fs.openSync(fichier.path, 'r');
    const tete = Buffer.alloc(16);
    fs.readSync(fd, tete, 0, 16, 0);
    fs.closeSync(fd);
    return SIGNATURES.some(s => s.test(tete));
  } catch {
    return false;
  }
};

// Adresse /uploads/... d'un fichier public ; null pour un document privé
const adressePublique = (f) => {
  const relatif = path.relative(DOSSIER_PUBLIC, f.path);
  return relatif.startsWith('..') || path.isAbsolute(relatif) ? null : `/uploads/${relatif.split(path.sep).join('/')}`;
};

const effacerPrive = (nom) => {
  if (!nom) return;
  fs.unlink(path.join(DOSSIER_PRIVE, path.basename(nom)), () => {});
  supprimerPrive(nom).catch(e => console.error('Document non effacé :', e.message));
};

// Demande refusée : les fichiers reçus sont retirés du disque et de la base
const effacerEnvoi = (req) => {
  const fichiers = [...(req.file ? [req.file] : []), ...Object.values(req.files || {}).flat()];
  for (const f of fichiers) {
    const chemin = adressePublique(f);
    if (!chemin) { effacerPrive(f.filename); continue; }
    fs.unlink(f.path, () => {});
    supprimer(chemin).catch(e => console.error('Image non effacée :', e.message));
  }
};

const verifierFichiers = async (req, res, next) => {
  const fichiers = [];
  if (req.file) fichiers.push(req.file);
  if (req.files) Object.values(req.files).flat().forEach(f => fichiers.push(f));
  const invalide = fichiers.find(f => !contenuValide(f));
  if (invalide) {
    fichiers.forEach(f => fs.unlink(f.path, () => {}));
    return res.status(400).json({ success: false, message: 'Fichier invalide ou corrompu' });
  }
  try {
    for (const f of fichiers) {
      const chemin = adressePublique(f);
      if (chemin) await enregistrer(chemin, f.path);
      else await enregistrerPrive(f.filename, f.path);
    }
  } catch (e) {
    effacerEnvoi(req);
    return fail(res, e);
  }
  next();
};

const avecVerification = (middleware) => [middleware, verifierFichiers];

const uploadRestaurant = multer({ storage: makeStorage('restaurants'), fileFilter: filtre(IMAGES), limits });
const uploadPlat       = multer({ storage: makeStorage('plats'),       fileFilter: filtre(IMAGES), limits });
// La photo de profil doit être une image ; la pièce justificative du livreur peut être un PDF
const filtreInscription = (req, file, cb) =>
  (file.fieldname === 'document' ? filtre(DOCUMENTS) : filtre(IMAGES))(req, file, cb);
const storagePrive = multer.diskStorage({
  destination: (req, file, cb) => { fs.mkdirSync(DOSSIER_PRIVE, { recursive: true }); cb(null, DOSSIER_PRIVE); },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${file.fieldname}-${req.user.id}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});
// La pièce (matricule / carte professionnelle) peut être un PDF ; les photos de plaque et de véhicule sont des images
const filtreDocuments = (req, file, cb) =>
  (file.fieldname === 'piece' ? filtre(DOCUMENTS) : filtre(IMAGES))(req, file, cb);
const uploadDocuments = multer({ storage: storagePrive, fileFilter: filtreDocuments, limits: { ...limits, files: 3 } });
const uploadAvatar     = multer({ storage: makeStorage('avatars'),     fileFilter: filtreInscription, limits });

module.exports = {
  restaurantImage: (champ) => avecVerification(uploadRestaurant.single(champ)),
  platImage:       (champ) => avecVerification(uploadPlat.single(champ)),
  avatarSeul:      () => avecVerification(uploadAvatar.single('avatar')),
  inscription:     () => avecVerification(uploadAvatar.fields([{ name: 'avatar', maxCount: 1 }, { name: 'document', maxCount: 1 }])),
  documentsLivreur: () => avecVerification(uploadDocuments.fields([
    { name: 'piece', maxCount: 1 }, { name: 'plaque', maxCount: 1 }, { name: 'vehicule', maxCount: 1 },
  ])),
  DOSSIER_PRIVE,
  DOSSIER_PUBLIC,
  effacerPrive,
  effacerEnvoi,
  cheminPublic: (dest, fichier) => (fichier ? `/uploads/${dest}/${fichier.filename}` : null),
};
