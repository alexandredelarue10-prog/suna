// Examens de Suna : site indépendant (comptes d'examinateurs à part, comme les dojos).
// Chaque examen a UN lien public à diffuser à tout le monde : le candidat saisit son nom, passe l'examen, puis retrouve
// sa copie et son résultat avec un code personnel. Aucun compte côté candidat, aucun envoi à faire.
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const pool = require('../police-suna/src/config/db');
const L = require('./lib');

const app = express();
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '1mb' }));

const SECRET = process.env.EXAMENS_SESSION_SECRET || process.env.SESSION_SECRET || 'dev-secret-a-changer';
const DUREE = 7 * 24 * 3600 * 1000;
const sig = (v) => crypto.createHmac('sha256', SECRET).update('exa.' + v).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const cookieOpts = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/examens' };
const h = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const bad = (res, code, error) => res.status(code).json({ error });
const txt = L.texte;
const int = (v) => Number.parseInt(v, 10);
// Grades du pôle Instruction, du plus élevé au plus bas (le « niveau » sert à comparer et à restreindre les droits).
const GRADES = [
  { cle: 'dirigeant', nom: 'Dirigeant Instruction', niveau: 8 },
  { cle: 'gerant', nom: 'Gérant Instruction', niveau: 7 },
  { cle: 'cogerant', nom: 'Co-gérant Instruction', niveau: 6 },
  { cle: 'maitre', nom: 'Maître instructeur', niveau: 5 },
  { cle: 'examinateur', nom: 'Examinateur', niveau: 4 },
  { cle: 'confirme', nom: 'Instructeur confirmé', niveau: 3 },
  { cle: 'instructeur', nom: 'Instructeur', niveau: 2 },
  { cle: 'test', nom: 'Instructeur en test', niveau: 1 },
];
const NIV = Object.fromEntries(GRADES.map((g) => [g.cle, g.niveau]));
// Niveau minimum requis pour chaque droit. Tous les grades peuvent consulter et saisir des cours.
const PERMS = {
  cours_publier: 2,   // publier un cours dans la bibliothèque des candidats
  examens: 4,         // créer/modifier des examens, ouvrir le lien, voir et corriger les copies, statistiques
  cours_autres: 5,    // modifier, publier ou supprimer les cours des autres instructeurs
  examens_autres: 6,  // supprimer les examens et copies des autres, renouveler un lien
  comptes: 6,         // valider les inscriptions, suspendre, attribuer les grades inférieurs au sien
  journal: 6,         // consulter le journal d'activité
};
const niv = (c) => (c.admin ? 99 : NIV[c.role] || 0);
const peut = (c, p) => niv(c) >= PERMS[p];
const nomGrade = (c) => (c.admin ? 'Administrateur du hub' : (GRADES.find((g) => g.cle === c.role) || {}).nom || c.role);
const infoCompte = (c) => c && { id: c.id, username: c.username, nom_rp: c.nom_rp, role: c.role, admin: !!c.admin, grade: nomGrade(c), niveau: niv(c),
  perms: Object.fromEntries(Object.keys(PERMS).map((k) => [k, peut(c, k)])), assignables: GRADES.filter((g) => g.niveau < niv(c)) };
const baseUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '') + '/examens';
const lienPublic = (req, slug) => `${baseUrl(req)}/candidat.html?e=${slug}`;
const lienCopie = (req, token) => `${baseUrl(req)}/candidat.html?t=${token}`;
const log = (req, action, detail) => pool.query('INSERT INTO exa_activite (nom, action, detail) VALUES ($1,$2,$3)', [req.compte ? req.compte.nom_rp : '—', action, detail || '']).catch(() => {});

// Limiteurs en mémoire (par IP) : anti-spam sur la création de copies et les essais de code.
const compteurs = new Map();
function autorise(cle, max, ms) {
  const now = Date.now(), e = compteurs.get(cle);
  if (!e || e.fin < now) { compteurs.set(cle, { n: 1, fin: now + ms }); return true; }
  e.n++; return e.n <= max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of compteurs) if (v.fin < now) compteurs.delete(k); }, 30 * 60 * 1000).unref();

/* ===================== Candidat : lien public de l'examen, puis lien personnel de la copie ===================== */
const ouverte = (e) => !!e.ouvert && (!e.date_limite || new Date(e.date_limite) > new Date());
async function examenParSlug(slug) {
  if (!/^[a-z0-9]{8,16}$/.test(String(slug))) return null;
  return (await pool.query('SELECT * FROM exa_examens WHERE slug=$1', [slug])).rows[0] || null;
}
async function chargerCopie(token) {
  if (!/^[0-9a-f]{48}$/.test(String(token))) return null;
  return (await pool.query('SELECT * FROM exa_copies WHERE token=$1', [token])).rows[0] || null;
}
const limite = (c) => (c.duree_min ? new Date(c.commence_le).getTime() + c.duree_min * 60000 + 60000 : new Date(c.expire_le).getTime());
const finLe = (c) => (c.duree_min && c.commence_le ? new Date(new Date(c.commence_le).getTime() + c.duree_min * 60000) : null);
const sorties = (v) => Math.min(999, Math.max(0, int(v) || 0));

// Rend la copie ; si l'examen est 100 % à choix et en « résultat immédiat », elle est corrigée et rendue sur-le-champ.
async function enregistrerSoumission(c, reponses, nbSorties) {
  const notes = {};
  for (const q of c.questions) { const n = L.noteAuto(q, reponses[q.id]); if (n !== null) notes[q.id] = n; }
  const { rows } = await pool.query(
    `UPDATE exa_copies SET statut='soumis', soumis_le=now(), reponses=$2::jsonb, notes=$3::jsonb, sorties=GREATEST(sorties,$4) WHERE id=$1 AND statut='commence' RETURNING *`,
    [c.id, JSON.stringify(reponses), JSON.stringify(notes), nbSorties || 0]);
  let r = rows[0];
  if (!r) return null;
  if (r.resultat_auto && r.questions.length && r.questions.every((q) => L.CHOIX.includes(q.type) && q.bonnes.length)) {
    const note = L.somme(Object.values(notes)), max = L.totalPoints(r.questions);
    const mention = max && (note / max) * 100 >= r.seuil ? 'Admis' : 'Ajourné';
    r = (await pool.query(`UPDATE exa_copies SET statut='corrige', resultat_rendu=TRUE, note_finale=$2, note_max=$3, mention=$4, corrige_le=now() WHERE id=$1 RETURNING *`, [r.id, note, max, mention])).rows[0];
  }
  return r;
}
async function verifierDelais(c) { // temps écoulé : la dernière sauvegarde automatique est rendue à la place du candidat
  if (c.statut === 'commence' && Date.now() > limite(c)) return (await enregistrerSoumission(c, c.reponses, 0)) || c;
  return c;
}
const reponsePrise = (c, req) => ({ token: c.token, code: c.code, lien: lienCopie(req, c.token), questions: L.questionsPubliques(c), reponses: c.reponses, fin_le: finLe(c), maintenant: new Date() });

app.get('/api/p/:slug', h(async (req, res) => {
  const e = await examenParSlug(req.params.slug);
  if (!e) return bad(res, 404, 'Ce lien n’est pas valide.');
  const ids = Array.isArray(e.cours_ids) ? e.cours_ids : [];
  const cours = ids.length ? (await pool.query('SELECT id, titre FROM exa_cours WHERE publie AND id = ANY($1::int[]) ORDER BY titre', [ids])).rows : [];
  res.json({ cours, titre: e.titre, description: e.description, duree_min: e.duree_min, nb_questions: e.questions.length, total_points: L.totalPoints(e.questions), info_label: e.info_label,
    ouvert: ouverte(e), ferme_par_date: !!e.ouvert && !ouverte(e), date_limite: e.date_limite, resultat_auto: e.resultat_auto, une_tentative: e.une_tentative });
}));
app.post('/api/p/:slug/commencer', h(async (req, res) => {
  const e = await examenParSlug(req.params.slug);
  if (!e) return bad(res, 404, 'Ce lien n’est pas valide.');
  if (!autorise('start:' + req.ip, 40, 3600 * 1000)) return bad(res, 429, 'Trop de copies démarrées depuis cette connexion. Réessaie plus tard.');
  if (!ouverte(e)) return bad(res, 403, e.ouvert ? 'La date limite de cet examen est dépassée.' : 'Cet examen n’est pas ouvert pour le moment.');
  const nom = txt((req.body || {}).nom, 80), info = txt((req.body || {}).info, 80);
  if (nom.length < 2) return bad(res, 400, 'Indique ton nom (2 caractères minimum).');
  if (e.une_tentative && (await pool.query('SELECT 1 FROM exa_copies WHERE examen_id=$1 AND lower(candidat_nom)=lower($2) LIMIT 1', [e.id, nom])).rows.length) {
    return res.status(409).json({ error: 'Une copie existe déjà à ce nom. Si c’est la tienne, reprends-la avec ton code.', existe: true });
  }
  const expire = new Date(Date.now() + (e.duree_min ? (e.duree_min + 30) * 60000 : 7 * 24 * 3600 * 1000));
  for (let essai = 0; essai < 6; essai++) {
    try {
      const c = (await pool.query(
        `INSERT INTO exa_copies (examen_id, titre, description, duree_min, seuil, melanger, questions, token, code, candidat_nom, candidat_info, statut, commence_le, expire_le, note_max, resultat_auto, montrer_corrections)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,'commence',now(),$12,$13,$14,$15) RETURNING *`,
        [e.id, e.titre, e.description, e.duree_min, e.seuil, e.melanger, JSON.stringify(e.questions), L.genToken(), L.genCode(), nom, info, expire, L.totalPoints(e.questions), e.resultat_auto, e.montrer_corrections])).rows[0];
      return res.status(201).json(reponsePrise(c, req));
    } catch (err) { if (err.code !== '23505') throw err; } // collision de code ou de jeton : on retente
  }
  bad(res, 500, 'Erreur serveur.');
}));
app.post('/api/p/:slug/reprendre', h(async (req, res) => { // retrouver sa copie avec son code (autre appareil, cache vidé…)
  if (!autorise('code:' + req.ip, 12, 15 * 60 * 1000)) return bad(res, 429, 'Trop d’essais. Réessaie dans 15 minutes.');
  const e = await examenParSlug(req.params.slug);
  const code = txt((req.body || {}).code, 12).toUpperCase().replace(/\s/g, '');
  if (!e || !/^[A-Z0-9]{6}$/.test(code)) return bad(res, 404, 'Code introuvable pour cet examen.');
  const c = (await pool.query('SELECT token FROM exa_copies WHERE examen_id=$1 AND code=$2', [e.id, code])).rows[0];
  return c ? res.json({ token: c.token }) : bad(res, 404, 'Code introuvable pour cet examen.');
}));

app.get('/api/public/:token', h(async (req, res) => {
  let c = await chargerCopie(req.params.token);
  if (!c) return bad(res, 404, 'Lien invalide.');
  c = await verifierDelais(c);
  if (c.statut === 'commence' && new Date(c.expire_le) < new Date()) return bad(res, 410, 'Cette copie a expiré.');
  const out = { statut: c.statut, candidat_nom: c.candidat_nom, code: c.code, titre: c.titre, description: c.description, duree_min: c.duree_min,
    nb_questions: c.questions.length, total_points: L.totalPoints(c.questions), fin_le: finLe(c), maintenant: new Date(), resultat_auto: c.resultat_auto };
  if (c.statut === 'corrige' && c.resultat_rendu) {
    const note = Number(c.note_finale), max = Number(c.note_max);
    out.resultat = { note, max, pourcentage: max ? Math.round((note / max) * 100) : 0, mention: c.mention, seuil: c.seuil, commentaire: c.commentaire,
      detail: c.questions.map((q) => ({ enonce: q.enonce, points: q.points, obtenu: c.notes[q.id] ?? 0, reponse: L.texteReponse(q, c.reponses[q.id]), commentaire: c.commentaires[q.id] || '',
        ...(c.montrer_corrections ? { attendu: L.CHOIX.includes(q.type) ? q.bonnes.map((i) => q.options[i]).join(', ') : '', explication: q.explication || '' } : {}) })) };
  }
  res.json(out);
}));
app.post('/api/public/:token/demarrer', h(async (req, res) => {
  let c = await chargerCopie(req.params.token);
  if (!c) return bad(res, 404, 'Lien invalide.');
  c = await verifierDelais(c);
  if (c.statut !== 'commence') return bad(res, 409, 'Cette copie a déjà été rendue.');
  res.json(reponsePrise(c, req));
}));
app.post('/api/public/:token/brouillon', h(async (req, res) => { // sauvegarde automatique
  let c = await chargerCopie(req.params.token);
  if (!c) return bad(res, 404, 'Lien invalide.');
  c = await verifierDelais(c);
  if (c.statut !== 'commence') return bad(res, 409, 'Cette copie a déjà été rendue.');
  await pool.query("UPDATE exa_copies SET reponses=$2::jsonb, sorties=GREATEST(sorties,$3) WHERE id=$1 AND statut='commence'", [c.id, JSON.stringify(L.nettoyerReponses(c.questions, (req.body || {}).reponses)), sorties((req.body || {}).sorties)]);
  res.json({ ok: true });
}));
app.post('/api/public/:token/soumettre', h(async (req, res) => {
  let c = await chargerCopie(req.params.token);
  if (!c) return bad(res, 404, 'Lien invalide.');
  c = await verifierDelais(c);
  if (c.statut !== 'commence') return res.json({ ok: true, deja: true }); // déjà rendue (par le candidat ou à la fin du temps)
  const reponses = L.nettoyerReponses(c.questions, (req.body || {}).reponses);
  const manquantes = c.questions.filter((q) => q.obligatoire && reponses[q.id] === undefined).map((q) => q.id);
  if (manquantes.length) return res.status(400).json({ error: 'Réponds aux questions obligatoires avant de rendre ta copie.', manquantes });
  const r = await enregistrerSoumission(c, reponses, sorties((req.body || {}).sorties));
  res.json({ ok: true, deja: !r, resultat_immediat: !!(r && r.resultat_rendu) });
}));

/* ===================== Cours : bibliothèque publique (cours publiés uniquement) ===================== */
const extrait = (t) => String(t || '').replace(/[#*>`\-\[\]()_]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 170);
app.get('/api/cours-public', h(async (req, res) => {
  const { rows } = await pool.query("SELECT id, titre, categorie, to_char(date_cours,'YYYY-MM-DD') AS date_cours, instructeur_nom, contenu FROM exa_cours WHERE publie ORDER BY categorie, 4 DESC NULLS LAST, id DESC LIMIT 500");
  res.json(rows.map(({ contenu, ...c }) => ({ ...c, extrait: extrait(contenu) })));
}));
app.get('/api/cours-public/:id', h(async (req, res) => {
  const c = (await pool.query("SELECT id, titre, categorie, contenu, to_char(date_cours,'YYYY-MM-DD') AS date_cours, instructeur_nom, liens FROM exa_cours WHERE id=$1 AND publie", [int(req.params.id) || 0])).rows[0];
  return c ? res.json(c) : bad(res, 404, 'Ce cours n’existe pas ou n’est pas publié.');
}));

/* ===================== Examinateurs : comptes ===================== */
app.use(h(async (req, res, next) => {
  req.compte = null;
  const m = /(?:^|;\s*)exa\.sid=([^;]+)/.exec(req.headers.cookie || '');
  if (m) {
    const [id, exp, s] = decodeURIComponent(m[1]).split('.');
    if (id && exp && s && Number(exp) > Date.now() && safeEq(s, sig(id + '.' + exp))) {
      const r = await pool.query('SELECT id, username, nom_rp, role, statut FROM exa_comptes WHERE id=$1', [Number(id)]);
      if (r.rows[0] && r.rows[0].statut === 'actif') req.compte = r.rows[0];
    }
  }
  if (!req.compte && req.hubAdmin) req.compte = { id: 0, username: 'admin', nom_rp: 'Administrateur', role: 'dirigeant', statut: 'actif', admin: true };
  next();
}));
const need = (p) => (req, res, next) => (!req.compte ? bad(res, 401, 'Connexion requise.') : !peut(req.compte, p) ? bad(res, 403, 'Ton grade ne permet pas cette action.') : next());

app.post('/api/inscription', h(async (req, res) => {
  if (!autorise('insc:' + req.ip, 10, 3600 * 1000)) return bad(res, 429, 'Trop d’inscriptions depuis cette connexion.');
  const b = req.body || {};
  const username = txt(b.username, 24), nom = txt(b.nom_rp, 40), mdp = String(b.mot_de_passe || '');
  if (!/^[a-zA-Z0-9_.-]{3,24}$/.test(username)) return bad(res, 400, 'Identifiant : 3 à 24 caractères (lettres, chiffres, _ . -).');
  if (nom.length < 2) return bad(res, 400, 'Nom RP trop court.');
  if (mdp.length < 8 || mdp.length > 100) return bad(res, 400, 'Mot de passe : 8 caractères minimum.');
  try { await pool.query("INSERT INTO exa_comptes (username, nom_rp, mdp_hash, role) VALUES ($1,$2,$3,'test')", [username.toLowerCase(), nom, await bcrypt.hash(mdp, 10)]); }
  catch (e) { return e.code === '23505' ? bad(res, 409, 'Identifiant déjà pris.') : Promise.reject(e); }
  res.json({ ok: true });
}));
app.post('/api/connexion', h(async (req, res) => {
  const b = req.body || {};
  const cle = 'login:' + req.ip;
  const m = (await pool.query('SELECT * FROM exa_comptes WHERE username=$1', [txt(b.username, 24).toLowerCase()])).rows[0];
  if (!m || !(await bcrypt.compare(String(b.mot_de_passe || ''), m.mdp_hash))) {
    return autorise(cle, 8, 15 * 60 * 1000) ? bad(res, 401, 'Identifiant ou mot de passe incorrect.') : bad(res, 429, 'Trop de tentatives. Réessaie dans 15 minutes.');
  }
  if (m.statut === 'en_attente') return bad(res, 403, "Ton inscription n'a pas encore été validée par un responsable.");
  if (m.statut === 'refuse') return bad(res, 403, 'Ton inscription a été refusée.');
  if (m.statut === 'suspendu') return bad(res, 403, 'Ton compte est suspendu. Contacte un responsable.');
  await pool.query('UPDATE exa_comptes SET derniere_connexion=now() WHERE id=$1', [m.id]);
  const exp = Date.now() + DUREE;
  res.cookie('exa.sid', `${m.id}.${exp}.${sig(m.id + '.' + exp)}`, { ...cookieOpts, maxAge: DUREE });
  res.json({ ok: true });
}));
app.post('/api/deconnexion', (req, res) => { res.clearCookie('exa.sid', cookieOpts); res.json({ ok: true }); });
app.get('/api/moi', h(async (req, res) => {
  const en_attente = req.compte && peut(req.compte, 'comptes') ? (await pool.query("SELECT COUNT(*)::int AS n FROM exa_comptes WHERE statut='en_attente'")).rows[0].n : 0;
  res.json({ compte: infoCompte(req.compte), en_attente });
}));

app.use('/api', (req, res, next) => (req.compte ? next() : bad(res, 401, 'Connexion requise.')));

app.use(['/api/examens', '/api/copies'], need('examens'));

app.put('/api/moi', h(async (req, res) => {
  if (req.compte.admin) return bad(res, 403, 'Compte administrateur du hub : rien à modifier ici.');
  const b = req.body || {};
  await pool.query("UPDATE exa_comptes SET nom_rp=COALESCE(NULLIF($1,''),nom_rp) WHERE id=$2", [txt(b.nom_rp, 40), req.compte.id]);
  if (b.mot_de_passe) {
    if (String(b.mot_de_passe).length < 8) return bad(res, 400, 'Mot de passe : 8 caractères minimum.');
    await pool.query('UPDATE exa_comptes SET mdp_hash=$1 WHERE id=$2', [await bcrypt.hash(String(b.mot_de_passe), 10), req.compte.id]);
  }
  res.json({ ok: true });
}));

/* ----- Responsable : comptes et journal ----- */
app.get('/api/comptes', need('comptes'), h(async (req, res) => {
  const rows = (await pool.query("SELECT id, username, nom_rp, role, statut, cree_le, derniere_connexion FROM exa_comptes ORDER BY (statut='en_attente') DESC, cree_le DESC")).rows;
  res.json(rows.map((m) => ({ ...m, grade: nomGrade(m), niveau: NIV[m.role] || 0, modifiable: m.id !== req.compte.id && niv(req.compte) > (NIV[m.role] || 0) })));
}));
app.put('/api/comptes/:id', need('comptes'), h(async (req, res) => {
  const b = req.body || {}, id = int(req.params.id);
  if (!id || req.compte.id === id) return bad(res, 400, 'Tu ne peux pas modifier ton propre compte ici.');
  const cible = (await pool.query('SELECT role, nom_rp FROM exa_comptes WHERE id=$1', [id])).rows[0];
  if (!cible) return bad(res, 404, 'Compte introuvable.');
  if (niv(req.compte) <= (NIV[cible.role] || 0)) return bad(res, 403, 'Tu ne peux pas modifier un compte de grade égal ou supérieur au tien.');
  const statut = ['actif', 'refuse', 'suspendu'].includes(b.statut) ? b.statut : null;
  const role = NIV[b.role] !== undefined ? b.role : null;
  if (!statut && !role) return bad(res, 400, 'Rien à modifier.');
  if (role && NIV[role] >= niv(req.compte)) return bad(res, 403, 'Tu ne peux pas attribuer un grade égal ou supérieur au tien.');
  await pool.query('UPDATE exa_comptes SET statut=COALESCE($2,statut), role=COALESCE($3,role) WHERE id=$1', [id, statut, role]);
  await log(req, 'compte_modifie', `${cible.nom_rp} : ${statut || ''}${role ? ' → ' + nomGrade({ role }) : ''}`.trim());
  res.json({ ok: true });
}));
app.delete('/api/comptes/:id', need('comptes'), h(async (req, res) => {
  const id = int(req.params.id);
  if (!id || req.compte.id === id) return bad(res, 400, 'Tu ne peux pas supprimer ton propre compte.');
  const cible = (await pool.query('SELECT role, nom_rp, username FROM exa_comptes WHERE id=$1', [id])).rows[0];
  if (!cible) return bad(res, 404, 'Compte introuvable.');
  if (niv(req.compte) <= (NIV[cible.role] || 0)) return bad(res, 403, 'Tu ne peux pas supprimer un compte de grade égal ou supérieur au tien.');
  // Ses cours, examens et corrections restent (le nom de l'auteur est conservé) ; sa session cesse de fonctionner aussitôt.
  await pool.query('DELETE FROM exa_comptes WHERE id=$1', [id]);
  await log(req, 'compte_supprime', `${cible.nom_rp} (@${cible.username}, ${nomGrade(cible)})`);
  res.json({ ok: true });
}));
app.get('/api/activite', need('journal'), h(async (req, res) => res.json((await pool.query('SELECT nom, action, detail, cree_le FROM exa_activite ORDER BY id DESC LIMIT 150')).rows)));

/* ----- Copies ----- */
const STATUTS = ['commence', 'soumis', 'corrige'];
app.get('/api/copies', h(async (req, res) => {
  const examenId = int(req.query.examen_id);
  const statut = STATUTS.includes(req.query.statut) ? req.query.statut : null;
  const { rows } = await pool.query(
    `SELECT id, examen_id, titre, candidat_nom, candidat_info, code, statut, commence_le, soumis_le, note_finale, note_max, mention, resultat_rendu, seuil, sorties,
            (statut='commence' AND expire_le < now()) AS expiree
     FROM exa_copies WHERE ($1::int IS NULL OR examen_id=$1) AND ($2::text IS NULL OR statut=$2)
     ORDER BY CASE statut WHEN 'soumis' THEN 0 WHEN 'commence' THEN 1 ELSE 2 END, COALESCE(soumis_le, commence_le) DESC LIMIT 1000`,
    [Number.isInteger(examenId) ? examenId : null, statut]);
  res.json(rows);
}));
async function copie(req, res) {
  const c = (await pool.query('SELECT * FROM exa_copies WHERE id=$1', [int(req.params.id) || 0])).rows[0];
  if (!c) bad(res, 404, 'Copie introuvable.');
  return c;
}
app.get('/api/copies/:id', h(async (req, res) => {
  const c = await copie(req, res); if (!c) return;
  const suivante = (await pool.query("SELECT id FROM exa_copies WHERE statut='soumis' AND examen_id IS NOT DISTINCT FROM $1::int AND id<>$2 ORDER BY soumis_le ASC LIMIT 1", [c.examen_id, c.id])).rows[0];
  res.json({ ...c, token: undefined, lien: lienCopie(req, c.token), suivante: suivante ? suivante.id : null, expiree: c.statut === 'commence' && new Date(c.expire_le) < new Date() });
}));
app.post('/api/copies/:id/corriger', h(async (req, res) => {
  const c = await copie(req, res); if (!c) return;
  if (!['soumis', 'corrige'].includes(c.statut)) return bad(res, 409, "Cette copie n'a pas encore été rendue par le candidat.");
  const rendre = !!(req.body || {}).rendre;
  if (c.resultat_rendu && !rendre) return bad(res, 409, 'Résultat déjà rendu : mets-le à jour, ou retire-le avant de modifier la correction.');
  const notes = {}, commentaires = {};
  for (const q of c.questions) {
    const n = req.body.notes ? req.body.notes[q.id] : undefined;
    if (n !== undefined && n !== null && n !== '') {
      const x = Number(n);
      if (!Number.isFinite(x) || x < 0 || x > q.points) return bad(res, 400, `Note invalide pour « ${q.enonce.slice(0, 40)} » (de 0 à ${q.points}).`);
      notes[q.id] = Math.round(x * 2) / 2;
    }
    const cm = txt(req.body.commentaires ? req.body.commentaires[q.id] : '', 1000);
    if (cm) commentaires[q.id] = cm;
  }
  const mention = L.MENTIONS.includes(req.body.mention) ? req.body.mention : '';
  const commentaire = txt(req.body.commentaire, 2000);
  if (rendre) {
    if (!mention) return bad(res, 400, 'Choisis une mention avant de rendre le résultat.');
    const sans = c.questions.filter((q) => notes[q.id] === undefined).length;
    if (sans) return bad(res, 400, `Il reste ${sans} question(s) sans note.`);
  }
  const noteFinale = L.somme(Object.values(notes)), noteMax = L.totalPoints(c.questions);
  const { rows } = await pool.query(
    `UPDATE exa_copies SET notes=$2::jsonb, commentaires=$3::jsonb, mention=$4, commentaire=$5, note_finale=$6, note_max=$7, corrige_par=$8, corrige_le=now(),
       statut=CASE WHEN $9 THEN 'corrige' ELSE statut END, resultat_rendu=(resultat_rendu OR $9) WHERE id=$1 RETURNING id, statut, resultat_rendu`,
    [c.id, JSON.stringify(notes), JSON.stringify(commentaires), mention, commentaire, noteFinale, noteMax, req.compte.id || null, rendre]);
  await log(req, rendre ? 'resultat_rendu' : 'copie_corrigee', `${c.titre} — ${c.candidat_nom}${rendre ? ` (${noteFinale}/${noteMax}, ${mention})` : ''}`);
  res.json({ copie: rows[0] });
}));
app.post('/api/copies/:id/retirer-resultat', h(async (req, res) => {
  const c = await copie(req, res); if (!c) return;
  await pool.query("UPDATE exa_copies SET resultat_rendu=FALSE, statut='soumis' WHERE id=$1 AND statut='corrige'", [c.id]);
  await log(req, 'resultat_retire', `${c.titre} — ${c.candidat_nom}`);
  res.json({ ok: true });
}));
app.delete('/api/copies/:id', h(async (req, res) => {
  const c = await copie(req, res); if (!c) return;
  if (!peut(req.compte, 'examens_autres')) return bad(res, 403, 'Seul un co-gérant ou un grade supérieur peut supprimer une copie.');
  await pool.query('DELETE FROM exa_copies WHERE id=$1', [c.id]);
  await log(req, 'copie_supprimee', `${c.titre} — ${c.candidat_nom}`);
  res.json({ ok: true });
}));
app.get('/api/copies/:id/pdf', h(async (req, res) => {
  const c = await copie(req, res); if (!c) return;
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ margin: 50 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="copie-${c.id}.pdf"`);
  doc.pipe(res);
  doc.fontSize(18).text('EXAMENS DE SUNA', { align: 'center' });
  doc.moveDown();
  doc.fontSize(14).text(c.titre);
  doc.fontSize(11).fillColor('gray').text(`Candidat : ${c.candidat_nom}${c.candidat_info ? ` (${c.candidat_info})` : ''}`);
  doc.text(`Commencé le ${c.commence_le ? L.dateFr(c.commence_le) : '—'}${c.soumis_le ? ` · rendu le ${L.dateFr(c.soumis_le)}` : ''}`);
  doc.fillColor('black').moveDown(0.5);
  if (c.note_finale !== null) {
    doc.fontSize(13).text(`Note : ${Number(c.note_finale)} / ${Number(c.note_max)}${c.mention ? ` — ${c.mention}` : ''}`);
    if (c.commentaire) doc.fontSize(10).fillColor('gray').text(c.commentaire).fillColor('black');
  }
  doc.moveDown();
  c.questions.forEach((q, i) => {
    doc.fontSize(11).text(`${i + 1}. ${q.enonce}`);
    doc.fontSize(10).fillColor('gray').text(`Réponse : ${L.texteReponse(q, c.reponses[q.id]) || '—'}`);
    doc.text(`Points : ${c.notes[q.id] === undefined ? '—' : c.notes[q.id]} / ${q.points}`);
    if (c.commentaires[q.id]) doc.text(`Commentaire : ${c.commentaires[q.id]}`);
    doc.fillColor('black').moveDown(0.6);
  });
  doc.end();
}));

/* ----- Cours : les instructeurs consignent les cours qu'ils ont donnés ----- */
function lireCours(b) {
  b = b || {};
  const titre = txt(b.titre, 150);
  if (!titre) return { error: 'Le titre est obligatoire.' };
  let dateCours = null;
  if (b.date_cours) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date_cours)) || Number.isNaN(new Date(b.date_cours).getTime())) return { error: 'Date du cours invalide.' }; dateCours = b.date_cours; }
  const participants = (Array.isArray(b.participants) ? b.participants : []).map((x) => txt(x, 80)).filter(Boolean).slice(0, 200);
  const liens = [];
  for (const l of (Array.isArray(b.liens) ? b.liens : []).slice(0, 10)) {
    const url = txt(l && l.url, 500), t = txt(l && l.titre, 80);
    if (!url) continue;
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return { error: 'Les liens doivent commencer par http:// ou https://.' };
    liens.push({ titre: t || url, url });
  }
  return { d: { titre, categorie: txt(b.categorie, 60), contenu: String(b.contenu ?? '').slice(0, 50000), date_cours: dateCours, instructeur_nom: txt(b.instructeur_nom, 60), participants, liens, publie: !!b.publie } };
}
const peutCours = (req, c) => peut(req.compte, 'cours_autres') || c.instructeur_id === req.compte.id;
app.get('/api/cours', h(async (req, res) => {
  const { rows } = await pool.query("SELECT id, titre, categorie, to_char(date_cours,'YYYY-MM-DD') AS date_cours, instructeur_nom, instructeur_id, publie, jsonb_array_length(participants) AS nb_participants, maj_le FROM exa_cours ORDER BY 4 DESC NULLS LAST, id DESC LIMIT 1000");
  res.json(rows.map(({ instructeur_id, ...c }) => ({ ...c, modifiable: peutCours(req, { instructeur_id }) })));
}));
app.get('/api/cours/:id', h(async (req, res) => {
  const c = (await pool.query("SELECT *, to_char(date_cours,'YYYY-MM-DD') AS d FROM exa_cours WHERE id=$1", [int(req.params.id) || 0])).rows[0];
  if (!c) return bad(res, 404, 'Cours introuvable.');
  c.date_cours = c.d; delete c.d;
  const exams = (await pool.query("SELECT id, titre FROM exa_examens WHERE cours_ids @> $1::jsonb ORDER BY titre", [JSON.stringify([c.id])])).rows;
  res.json({ ...c, modifiable: peutCours(req, c), examens: exams, lien_public: c.publie ? `${baseUrl(req)}/cours.html?c=${c.id}` : null });
}));
app.post('/api/cours', h(async (req, res) => {
  const r = lireCours(req.body); if (r.error) return bad(res, 400, r.error);
  const d = r.d;
  const c = (await pool.query(`INSERT INTO exa_cours (titre, categorie, contenu, date_cours, instructeur_id, instructeur_nom, participants, liens, publie) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9) RETURNING id`,
    [d.titre, d.categorie, d.contenu, d.date_cours, req.compte.id || null, d.instructeur_nom || req.compte.nom_rp, JSON.stringify(d.participants), JSON.stringify(d.liens), d.publie && peut(req.compte, 'cours_publier')])).rows[0];
  await log(req, 'cours_cree', d.titre);
  res.status(201).json({ id: c.id });
}));
app.put('/api/cours/:id', h(async (req, res) => {
  const id = int(req.params.id) || 0;
  const cur = (await pool.query('SELECT instructeur_id, publie FROM exa_cours WHERE id=$1', [id])).rows[0];
  if (!cur) return bad(res, 404, 'Cours introuvable.');
  if (!peutCours(req, cur)) return bad(res, 403, 'Seul l’instructeur qui a saisi ce cours, ou un Maître instructeur et plus, peut le modifier.');
  const r = lireCours(req.body); if (r.error) return bad(res, 400, r.error);
  const d = r.d;
  await pool.query(`UPDATE exa_cours SET titre=$1, categorie=$2, contenu=$3, date_cours=$4, instructeur_nom=COALESCE(NULLIF($5,''),instructeur_nom), participants=$6::jsonb, liens=$7::jsonb, publie=$8, maj_le=now() WHERE id=$9`,
    [d.titre, d.categorie, d.contenu, d.date_cours, d.instructeur_nom, JSON.stringify(d.participants), JSON.stringify(d.liens), peut(req.compte, 'cours_publier') ? d.publie : cur.publie, id]);
  await log(req, 'cours_modifie', d.titre);
  res.json({ id });
}));
app.post('/api/cours/:id/publier', h(async (req, res) => {
  const id = int(req.params.id) || 0;
  const cur = (await pool.query('SELECT instructeur_id, titre FROM exa_cours WHERE id=$1', [id])).rows[0];
  if (!cur) return bad(res, 404, 'Cours introuvable.');
  if (!peutCours(req, cur)) return bad(res, 403, 'Seul l’instructeur qui a saisi ce cours, ou un Maître instructeur et plus, peut le publier.');
  if (!peut(req.compte, 'cours_publier')) return bad(res, 403, 'Un instructeur en test ne peut pas publier de cours : demande à un instructeur confirmé ou supérieur.');
  const publie = !!(req.body || {}).publie;
  await pool.query('UPDATE exa_cours SET publie=$2, maj_le=now() WHERE id=$1', [id, publie]);
  await log(req, publie ? 'cours_publie' : 'cours_masque', cur.titre);
  res.json({ ok: true });
}));
app.delete('/api/cours/:id', h(async (req, res) => {
  const id = int(req.params.id) || 0;
  const cur = (await pool.query('SELECT instructeur_id, titre FROM exa_cours WHERE id=$1', [id])).rows[0];
  if (!cur) return bad(res, 404, 'Cours introuvable.');
  if (!peutCours(req, cur)) return bad(res, 403, 'Seul l’instructeur qui a saisi ce cours, ou un Maître instructeur et plus, peut le supprimer.');
  await pool.query('DELETE FROM exa_cours WHERE id=$1', [id]);
  await pool.query("UPDATE exa_examens SET cours_ids = COALESCE((SELECT jsonb_agg(x) FROM jsonb_array_elements(cours_ids) x WHERE x <> to_jsonb($1::int)), '[]'::jsonb) WHERE cours_ids @> $2::jsonb", [id, JSON.stringify([id])]);
  await log(req, 'cours_supprime', cur.titre);
  res.json({ ok: true });
}));

/* ----- Examens ----- */
function lireExamen(b) {
  b = b || {};
  const titre = txt(b.titre, 150);
  if (!titre) return { error: 'Le titre est obligatoire.' };
  let duree = null;
  if (b.duree_min !== null && b.duree_min !== undefined && b.duree_min !== '') {
    duree = int(b.duree_min);
    if (!Number.isInteger(duree) || duree < 1 || duree > 600) return { error: 'La durée doit être entre 1 et 600 minutes.' };
  }
  const seuil = int(b.seuil);
  if (!Number.isInteger(seuil) || seuil < 0 || seuil > 100) return { error: 'Le seuil de réussite doit être entre 0 et 100 %.' };
  let dateLimite = null;
  if (b.date_limite) { dateLimite = new Date(b.date_limite); if (Number.isNaN(dateLimite.getTime())) return { error: 'Date limite invalide.' }; }
  const q = L.nettoyerQuestions(b.questions);
  if (q.error) return { error: q.error };
  const coursIds = [...new Set((Array.isArray(b.cours_ids) ? b.cours_ids : []).map(Number).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 20);
  const toutAuto = q.questions.every((x) => L.CHOIX.includes(x.type) && x.bonnes.length);
  if (b.resultat_auto && !toutAuto) return { error: 'Le résultat immédiat n’est possible que si toutes les questions sont à choix, avec leur bonne réponse.' };
  return { d: { titre, description: txt(b.description, 2000), duree, seuil, melanger: !!b.melanger, ouvert: !!b.ouvert, date_limite: dateLimite, une_tentative: b.une_tentative !== false,
    info_label: txt(b.info_label, 40), resultat_auto: !!b.resultat_auto, montrer_corrections: !!b.montrer_corrections, questions: q.questions, cours_ids: coursIds } };
}
const COLS = 'titre, description, duree_min, seuil, melanger, ouvert, date_limite, une_tentative, info_label, resultat_auto, montrer_corrections, questions, cours_ids';
const vals = (d) => [d.titre, d.description, d.duree, d.seuil, d.melanger, d.ouvert, d.date_limite, d.une_tentative, d.info_label, d.resultat_auto, d.montrer_corrections, JSON.stringify(d.questions), JSON.stringify(d.cours_ids || [])];
const coursExistants = async (d) => { d.cours_ids = d.cours_ids.length ? (await pool.query('SELECT id FROM exa_cours WHERE id = ANY($1::int[]) ORDER BY id', [d.cours_ids])).rows.map((r) => r.id) : []; };
const avecLien = (req, e) => ({ ...e, lien: lienPublic(req, e.slug) });
async function creerExamen(d, compte) {
  for (let i = 0; i < 6; i++) {
    try {
      return (await pool.query(`INSERT INTO exa_examens (${COLS}, slug, cree_par, cree_par_nom) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16) RETURNING *`, [...vals(d), L.genSlug(), compte.id || null, compte.nom_rp])).rows[0];
    } catch (err) { if (err.code !== '23505') throw err; }
  }
  throw new Error('slug');
}
const peutGerer = (req, e) => peut(req.compte, 'examens_autres') || e.cree_par === req.compte.id;

app.get('/api/stats', h(async (req, res) => {
  if (!peut(req.compte, 'examens')) return res.json({ cours: (await pool.query('SELECT COUNT(*)::int AS n FROM exa_cours')).rows[0].n });
  res.json((await pool.query(`SELECT COUNT(*) FILTER (WHERE statut='soumis')::int AS a_corriger, COUNT(*) FILTER (WHERE statut='commence')::int AS en_cours,
    COUNT(*) FILTER (WHERE statut='corrige')::int AS corrigees, (SELECT COUNT(*)::int FROM exa_examens WHERE ouvert) AS ouverts, (SELECT COUNT(*)::int FROM exa_cours) AS cours FROM exa_copies`)).rows[0]);
}));
app.get('/api/examens', h(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT e.*, (SELECT COUNT(*)::int FROM exa_copies c WHERE c.examen_id=e.id) AS nb_copies,
       (SELECT COUNT(*)::int FROM exa_copies c WHERE c.examen_id=e.id AND c.statut='soumis') AS a_corriger,
       (SELECT COUNT(*)::int FROM exa_copies c WHERE c.examen_id=e.id AND c.statut='commence') AS en_cours
     FROM exa_examens e ORDER BY e.ouvert DESC, e.maj_le DESC`);
  res.json(rows.map(({ questions, ...e }) => ({ ...avecLien(req, e), modifiable: peutGerer(req, e), nb_questions: questions.length, total_points: L.totalPoints(questions), ouverte: ouverte(e) })));
}));
app.get('/api/examens/:id', h(async (req, res) => {
  const e = (await pool.query('SELECT * FROM exa_examens WHERE id=$1', [int(req.params.id) || 0])).rows[0];
  return e ? res.json(avecLien(req, e)) : bad(res, 404, 'Examen introuvable.');
}));
app.post('/api/examens', h(async (req, res) => {
  const r = lireExamen(req.body); if (r.error) return bad(res, 400, r.error);
  await coursExistants(r.d);
  const e = await creerExamen(r.d, req.compte);
  await log(req, 'examen_cree', r.d.titre);
  res.status(201).json(avecLien(req, e));
}));
app.put('/api/examens/:id', h(async (req, res) => {
  const r = lireExamen(req.body); if (r.error) return bad(res, 400, r.error);
  await coursExistants(r.d);
  const e = (await pool.query(`UPDATE exa_examens SET titre=$1, description=$2, duree_min=$3, seuil=$4, melanger=$5, ouvert=$6, date_limite=$7, une_tentative=$8, info_label=$9, resultat_auto=$10,
    montrer_corrections=$11, questions=$12::jsonb, cours_ids=$13::jsonb, maj_le=now() WHERE id=$14 RETURNING *`, [...vals(r.d), int(req.params.id) || 0])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  await log(req, 'examen_modifie', r.d.titre);
  res.json(avecLien(req, e));
}));
app.post('/api/examens/:id/ouvrir', h(async (req, res) => { // ouvre ou ferme l'accès par le lien public
  const ouvert = !!(req.body || {}).ouvert;
  const e = (await pool.query('UPDATE exa_examens SET ouvert=$2, maj_le=now() WHERE id=$1 RETURNING titre, ouvert', [int(req.params.id) || 0, ouvert])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  await log(req, ouvert ? 'examen_ouvert' : 'examen_ferme', e.titre);
  res.json({ ok: true });
}));
app.post('/api/examens/:id/nouveau-lien', h(async (req, res) => { // l'ancien lien cesse de fonctionner
  const id = int(req.params.id) || 0;
  const e = (await pool.query('SELECT titre, cree_par FROM exa_examens WHERE id=$1', [id])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  if (!peutGerer(req, e)) return bad(res, 403, 'Seul son auteur ou un co-gérant et plus peut changer ce lien.');
  const slug = L.genSlug();
  await pool.query('UPDATE exa_examens SET slug=$2 WHERE id=$1', [id, slug]);
  await log(req, 'lien_renouvele', e.titre);
  res.json({ lien: lienPublic(req, slug) });
}));
app.delete('/api/examens/:id', h(async (req, res) => {
  const e = (await pool.query('SELECT titre, cree_par FROM exa_examens WHERE id=$1', [int(req.params.id) || 0])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  if (!peutGerer(req, e)) return bad(res, 403, 'Seul son auteur ou un co-gérant et plus peut supprimer cet examen.');
  await pool.query('DELETE FROM exa_examens WHERE id=$1', [int(req.params.id)]); // les copies déjà rendues sont conservées
  await log(req, 'examen_supprime', e.titre);
  res.json({ ok: true });
}));
app.delete('/api/examens/:id/copies', h(async (req, res) => { // repartir à zéro (copies de test…)
  const e = (await pool.query('SELECT titre, cree_par FROM exa_examens WHERE id=$1', [int(req.params.id) || 0])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  if (!peutGerer(req, e)) return bad(res, 403, 'Seul son auteur ou un co-gérant et plus peut vider les copies.');
  const r = await pool.query('DELETE FROM exa_copies WHERE examen_id=$1', [int(req.params.id)]);
  await log(req, 'copies_supprimees', `${e.titre} (${r.rowCount})`);
  res.json({ supprimees: r.rowCount });
}));
app.post('/api/examens/:id/dupliquer', h(async (req, res) => {
  const src = (await pool.query('SELECT * FROM exa_examens WHERE id=$1', [int(req.params.id) || 0])).rows[0];
  if (!src) return bad(res, 404, 'Examen introuvable.');
  const e = await creerExamen({ titre: (src.titre + ' (copie)').slice(0, 150), description: src.description, duree: src.duree_min, seuil: src.seuil, melanger: src.melanger, ouvert: false,
    date_limite: null, une_tentative: src.une_tentative, info_label: src.info_label, resultat_auto: src.resultat_auto, montrer_corrections: src.montrer_corrections, questions: src.questions, cours_ids: src.cours_ids }, req.compte);
  await log(req, 'examen_cree', e.titre);
  res.status(201).json(avecLien(req, e));
}));

// Statistiques d'un examen : moyenne, taux de réussite, répartition des notes, réussite par question.
app.get('/api/examens/:id/stats', h(async (req, res) => {
  const id = int(req.params.id) || 0;
  const e = (await pool.query('SELECT titre, seuil, questions FROM exa_examens WHERE id=$1', [id])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  const copies = (await pool.query("SELECT questions, reponses, notes, statut, note_finale, note_max, resultat_rendu FROM exa_copies WHERE examen_id=$1", [id])).rows;
  const rendues = copies.filter((c) => c.statut === 'soumis' || c.statut === 'corrige');
  const notees = copies.filter((c) => c.statut === 'corrige' && c.note_max > 0);
  const pcts = notees.map((c) => (Number(c.note_finale) / Number(c.note_max)) * 100);
  const histo = Array(10).fill(0);
  pcts.forEach((p) => { histo[Math.min(9, Math.floor(p / 10))]++; });
  const questions = e.questions.map((q) => {
    let n = 0, ok = 0, tot = 0, cnt = 0;
    for (const c of rendues) {
      const sq = c.questions.find((x) => x.id === q.id); if (!sq) continue;
      if (L.CHOIX.includes(sq.type) && sq.bonnes.length) { n++; if (L.noteAuto(sq, c.reponses[q.id]) === sq.points) ok++; }
      else if (c.notes[q.id] !== undefined && sq.points > 0) { cnt++; tot += c.notes[q.id] / sq.points; }
    }
    const taux = n ? Math.round((ok / n) * 100) : cnt ? Math.round((tot / cnt) * 100) : null;
    return { enonce: q.enonce, type: q.type, taux, base: n || cnt };
  });
  res.json({ titre: e.titre, seuil: e.seuil, total: copies.length, en_cours: copies.filter((c) => c.statut === 'commence').length, rendues: rendues.length, a_corriger: copies.filter((c) => c.statut === 'soumis').length,
    corrigees: notees.length, moyenne: pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null,
    reussite: pcts.length ? Math.round((pcts.filter((p) => p >= e.seuil).length / pcts.length) * 100) : null, histo, questions });
}));
app.get('/api/examens/:id/export.csv', h(async (req, res) => {
  const id = int(req.params.id) || 0;
  const e = (await pool.query('SELECT titre FROM exa_examens WHERE id=$1', [id])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  const { rows } = await pool.query('SELECT * FROM exa_copies WHERE examen_id=$1 ORDER BY candidat_nom', [id]);
  const ST = { commence: 'En cours', soumis: 'À corriger', corrige: 'Corrigé' };
  const lignes = [['Candidat', 'Information', 'Code', 'Statut', 'Note', 'Sur', 'Pourcentage', 'Mention', 'Résultat rendu', 'Commencé le', 'Rendu le', 'Sorties de page'].map(L.csv).join(';')];
  for (const c of rows) {
    const note = c.note_finale === null ? '' : Number(c.note_finale), max = c.note_max === null ? '' : Number(c.note_max);
    lignes.push([c.candidat_nom, c.candidat_info, c.code, ST[c.statut] || c.statut, note, max, note !== '' && max ? Math.round((note / max) * 100) + ' %' : '', c.mention, c.resultat_rendu ? 'oui' : 'non',
      c.commence_le ? L.dateFr(c.commence_le) : '', c.soumis_le ? L.dateFr(c.soumis_le) : '', c.sorties].map(L.csv).join(';'));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="resultats-${id}.csv"`);
  res.send('\ufeff' + lignes.join('\r\n') + '\r\n');
}));

app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => { console.error('[examens]', err.message); bad(res, 500, 'Erreur serveur.'); });

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS exa_comptes (id SERIAL PRIMARY KEY, username TEXT UNIQUE NOT NULL, nom_rp TEXT NOT NULL, mdp_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'test', statut TEXT NOT NULL DEFAULT 'en_attente', discord_id TEXT DEFAULT '', cree_le TIMESTAMPTZ DEFAULT now(), derniere_connexion TIMESTAMPTZ);
    CREATE TABLE IF NOT EXISTS exa_examens (id SERIAL PRIMARY KEY, titre TEXT NOT NULL, description TEXT DEFAULT '', duree_min INT, seuil INT NOT NULL DEFAULT 50,
      melanger BOOLEAN NOT NULL DEFAULT FALSE, actif BOOLEAN NOT NULL DEFAULT TRUE, questions JSONB NOT NULL DEFAULT '[]', cree_par INT, cree_par_nom TEXT DEFAULT '',
      cree_le TIMESTAMPTZ DEFAULT now(), maj_le TIMESTAMPTZ DEFAULT now());
    CREATE TABLE IF NOT EXISTS exa_copies (id SERIAL PRIMARY KEY, examen_id INT REFERENCES exa_examens(id) ON DELETE SET NULL, titre TEXT NOT NULL, description TEXT DEFAULT '',
      duree_min INT, seuil INT NOT NULL DEFAULT 50, melanger BOOLEAN NOT NULL DEFAULT FALSE, questions JSONB NOT NULL DEFAULT '[]', token TEXT UNIQUE NOT NULL,
      candidat_nom TEXT NOT NULL, candidat_discord_id TEXT DEFAULT '', statut TEXT NOT NULL DEFAULT 'commence', expire_le TIMESTAMPTZ NOT NULL,
      envoye_par INT, envoye_par_nom TEXT DEFAULT '', envoye_le TIMESTAMPTZ NOT NULL DEFAULT now(), commence_le TIMESTAMPTZ, soumis_le TIMESTAMPTZ,
      reponses JSONB NOT NULL DEFAULT '{}', notes JSONB NOT NULL DEFAULT '{}', commentaires JSONB NOT NULL DEFAULT '{}', note_finale NUMERIC(6,1), note_max NUMERIC(6,1),
      mention TEXT DEFAULT '', commentaire TEXT DEFAULT '', corrige_par INT, corrige_le TIMESTAMPTZ, resultat_rendu BOOLEAN NOT NULL DEFAULT FALSE, dm_envoye BOOLEAN NOT NULL DEFAULT FALSE);
    CREATE TABLE IF NOT EXISTS exa_activite (id SERIAL PRIMARY KEY, nom TEXT, action TEXT NOT NULL, detail TEXT DEFAULT '', cree_le TIMESTAMPTZ DEFAULT now());
    -- Évolutions : lien public unique par examen, accès ouvert/fermé, résultat immédiat, code et suivi des copies
    ALTER TABLE exa_examens ADD COLUMN IF NOT EXISTS slug TEXT;
    ALTER TABLE exa_examens ADD COLUMN IF NOT EXISTS ouvert BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE exa_examens ADD COLUMN IF NOT EXISTS date_limite TIMESTAMPTZ;
    ALTER TABLE exa_examens ADD COLUMN IF NOT EXISTS une_tentative BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE exa_examens ADD COLUMN IF NOT EXISTS info_label TEXT NOT NULL DEFAULT '';
    ALTER TABLE exa_examens ADD COLUMN IF NOT EXISTS resultat_auto BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE exa_examens ADD COLUMN IF NOT EXISTS montrer_corrections BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE exa_copies ADD COLUMN IF NOT EXISTS code TEXT;
    ALTER TABLE exa_copies ADD COLUMN IF NOT EXISTS candidat_info TEXT NOT NULL DEFAULT '';
    ALTER TABLE exa_copies ADD COLUMN IF NOT EXISTS sorties INT NOT NULL DEFAULT 0;
    ALTER TABLE exa_copies ADD COLUMN IF NOT EXISTS resultat_auto BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE exa_copies ADD COLUMN IF NOT EXISTS montrer_corrections BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE TABLE IF NOT EXISTS exa_cours (id SERIAL PRIMARY KEY, titre TEXT NOT NULL, categorie TEXT NOT NULL DEFAULT '', contenu TEXT NOT NULL DEFAULT '', date_cours DATE,
      instructeur_id INT, instructeur_nom TEXT NOT NULL DEFAULT '', participants JSONB NOT NULL DEFAULT '[]', liens JSONB NOT NULL DEFAULT '[]', publie BOOLEAN NOT NULL DEFAULT FALSE,
      cree_le TIMESTAMPTZ DEFAULT now(), maj_le TIMESTAMPTZ DEFAULT now());
    ALTER TABLE exa_examens ADD COLUMN IF NOT EXISTS cours_ids JSONB NOT NULL DEFAULT '[]';
    UPDATE exa_comptes SET role='gerant' WHERE role='responsable'; -- anciens « responsables » -> Gérant Instruction
    CREATE UNIQUE INDEX IF NOT EXISTS idx_exa_examens_slug ON exa_examens(slug);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_exa_copies_code ON exa_copies(code);
    DROP INDEX IF EXISTS idx_exa_copies_examen;
    CREATE INDEX IF NOT EXISTS idx_exa_copies_examen2 ON exa_copies(examen_id, statut);`);
  for (const r of (await pool.query('SELECT id FROM exa_examens WHERE slug IS NULL')).rows) await pool.query('UPDATE exa_examens SET slug=$2 WHERE id=$1', [r.id, L.genSlug()]);
}

module.exports = { app, init };
