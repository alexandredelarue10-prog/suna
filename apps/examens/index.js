// Examens de Suna : site indépendant (comptes d'examinateurs à part, comme les dojos).
// Les examinateurs créent des questionnaires, les envoient directement aux candidats (lien personnel + DM Discord),
// corrigent les copies et rendent les résultats. Le candidat n'a pas besoin de compte.
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const pool = require('../police-suna/src/config/db');
const L = require('./lib');

// Le bot Discord est celui du serveur (même processus que police-suna) ; sans lui, les envois restent possibles par lien.
let discord = { envoyerDM: async () => ({ success: false, reason: 'bot_non_configure' }) };
try { discord = require('../police-suna/src/utils/discordNotifier'); } catch (_) { /* bot indisponible */ }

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
const ROLES = { examinateur: 1, responsable: 2 };
const niv = (c) => ROLES[c.role] || 0;
const baseUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '') + '/examens';
const lien = (req, token) => `${baseUrl(req)}/candidat.html?t=${token}`;
const log = (req, action, detail) => pool.query('INSERT INTO exa_activite (nom, action, detail) VALUES ($1,$2,$3)', [req.compte ? req.compte.nom_rp : 'Candidat', action, detail || '']).catch(() => {});
const prevenir = async (c, message) => (c.candidat_discord_id ? discord.envoyerDM(c.candidat_discord_id, message) : { success: false, reason: 'id_discord_absent' });
async function prevenirCompte(id, message) {
  if (!id) return;
  const { rows } = await pool.query('SELECT discord_id FROM exa_comptes WHERE id=$1', [id]);
  if (rows[0] && rows[0].discord_id) discord.envoyerDM(rows[0].discord_id, message).catch(() => {});
}

/* ===================== Candidat : lien personnel, sans compte ===================== */
async function charger(token) {
  if (!/^[0-9a-f]{48}$/.test(String(token))) return null;
  return (await pool.query('SELECT * FROM exa_copies WHERE token=$1', [token])).rows[0] || null;
}
async function enregistrerSoumission(c, reponses) {
  const notes = {};
  for (const q of c.questions) { const n = L.noteAuto(q, reponses[q.id]); if (n !== null) notes[q.id] = n; }
  const { rows } = await pool.query(
    `UPDATE exa_copies SET statut='soumis', soumis_le=now(), reponses=$2::jsonb, notes=$3::jsonb WHERE id=$1 AND statut='commence' RETURNING *`,
    [c.id, JSON.stringify(reponses), JSON.stringify(notes)]);
  if (!rows[0]) return null;
  await pool.query('INSERT INTO exa_activite (nom, action, detail) VALUES ($1,$2,$3)', [c.candidat_nom, 'copie_rendue', c.titre]).catch(() => {});
  prevenirCompte(c.envoye_par, `📥 ${c.candidat_nom} a rendu sa copie « ${c.titre} ».`);
  return rows[0];
}
const limite = (c) => (c.duree_min ? new Date(c.commence_le).getTime() + c.duree_min * 60000 + 60000 : new Date(c.expire_le).getTime());
async function verifierDelais(c) { // temps écoulé : la dernière sauvegarde automatique est rendue à la place du candidat
  if (c.statut === 'commence' && Date.now() > limite(c)) return (await enregistrerSoumission(c, c.reponses)) || c;
  return c;
}
const expire = (c) => new Date(c.expire_le) < new Date();
const finLe = (c) => (c.duree_min && c.commence_le ? new Date(new Date(c.commence_le).getTime() + c.duree_min * 60000) : null);

app.get('/api/public/:token', h(async (req, res) => {
  let c = await charger(req.params.token);
  if (!c) return bad(res, 404, 'Lien invalide.');
  c = await verifierDelais(c);
  if (['envoye', 'commence'].includes(c.statut) && expire(c)) return bad(res, 410, 'Ce lien a expiré. Demande un nouvel envoi à ton examinateur.');
  const out = { statut: c.statut, candidat_nom: c.candidat_nom, titre: c.titre, description: c.description, duree_min: c.duree_min,
    nb_questions: c.questions.length, total_points: L.totalPoints(c.questions), expire_le: c.expire_le, fin_le: finLe(c), maintenant: new Date() };
  if (c.statut === 'corrige' && c.resultat_rendu) {
    const note = Number(c.note_finale), max = Number(c.note_max);
    out.resultat = { note, max, pourcentage: max ? Math.round((note / max) * 100) : 0, mention: c.mention, seuil: c.seuil, commentaire: c.commentaire,
      detail: c.questions.map((q) => ({ enonce: q.enonce, points: q.points, obtenu: c.notes[q.id] ?? 0, reponse: L.texteReponse(q, c.reponses[q.id]), commentaire: c.commentaires[q.id] || '' })) };
  }
  res.json(out);
}));
app.post('/api/public/:token/demarrer', h(async (req, res) => {
  let c = await charger(req.params.token);
  if (!c) return bad(res, 404, 'Lien invalide.');
  c = await verifierDelais(c);
  if (c.statut === 'envoye') {
    if (expire(c)) return bad(res, 410, 'Ce lien a expiré.');
    const { rows } = await pool.query(`UPDATE exa_copies SET statut='commence', commence_le=now() WHERE id=$1 AND statut='envoye' RETURNING *`, [c.id]);
    c = rows[0] || (await charger(req.params.token));
  }
  if (c.statut !== 'commence') return bad(res, 409, 'Cette copie a déjà été rendue.');
  res.json({ questions: L.questionsPubliques(c), reponses: c.reponses, fin_le: finLe(c), maintenant: new Date() });
}));
app.post('/api/public/:token/brouillon', h(async (req, res) => { // sauvegarde automatique
  let c = await charger(req.params.token);
  if (!c) return bad(res, 404, 'Lien invalide.');
  c = await verifierDelais(c);
  if (c.statut !== 'commence') return bad(res, 409, 'Cette copie a déjà été rendue.');
  await pool.query("UPDATE exa_copies SET reponses=$2::jsonb WHERE id=$1 AND statut='commence'", [c.id, JSON.stringify(L.nettoyerReponses(c.questions, (req.body || {}).reponses))]);
  res.json({ ok: true });
}));
app.post('/api/public/:token/soumettre', h(async (req, res) => {
  let c = await charger(req.params.token);
  if (!c) return bad(res, 404, 'Lien invalide.');
  c = await verifierDelais(c);
  if (c.statut !== 'commence') return res.json({ ok: true, deja: true });
  const reponses = L.nettoyerReponses(c.questions, (req.body || {}).reponses);
  const manquantes = c.questions.filter((q) => q.obligatoire && reponses[q.id] === undefined).map((q) => q.id);
  if (manquantes.length) return res.status(400).json({ error: 'Réponds aux questions obligatoires avant de rendre ta copie.', manquantes });
  res.json({ ok: true, deja: !(await enregistrerSoumission(c, reponses)) });
}));

/* ===================== Examinateurs : comptes ===================== */
app.use(h(async (req, res, next) => {
  req.compte = null;
  const m = /(?:^|;\s*)exa\.sid=([^;]+)/.exec(req.headers.cookie || '');
  if (m) {
    const [id, exp, s] = decodeURIComponent(m[1]).split('.');
    if (id && exp && s && Number(exp) > Date.now() && safeEq(s, sig(id + '.' + exp))) {
      const r = await pool.query('SELECT id, username, nom_rp, role, statut, discord_id FROM exa_comptes WHERE id=$1', [Number(id)]);
      if (r.rows[0] && r.rows[0].statut === 'actif') req.compte = r.rows[0];
    }
  }
  if (!req.compte && req.hubAdmin) req.compte = { id: 0, username: 'admin', nom_rp: 'Administrateur', role: 'responsable', statut: 'actif', discord_id: '', admin: true };
  next();
}));
const need = (n) => (req, res, next) => (!req.compte ? bad(res, 401, 'Connexion requise.') : niv(req.compte) < n ? bad(res, 403, 'Réservé au responsable.') : next());
const essais = new Map();
const bloque = (ip) => { const e = essais.get(ip); return !!e && e.fin > Date.now() && e.n >= 8; };
const echec = (ip) => { const e = essais.get(ip); if (!e || e.fin < Date.now()) essais.set(ip, { n: 1, fin: Date.now() + 15 * 60 * 1000 }); else e.n++; };

app.post('/api/inscription', h(async (req, res) => {
  const b = req.body || {};
  const username = txt(b.username, 24), nom = txt(b.nom_rp, 40), mdp = String(b.mot_de_passe || '');
  if (!/^[a-zA-Z0-9_.-]{3,24}$/.test(username)) return bad(res, 400, 'Identifiant : 3 à 24 caractères (lettres, chiffres, _ . -).');
  if (nom.length < 2) return bad(res, 400, 'Nom RP trop court.');
  if (mdp.length < 8 || mdp.length > 100) return bad(res, 400, 'Mot de passe : 8 caractères minimum.');
  try { await pool.query('INSERT INTO exa_comptes (username, nom_rp, mdp_hash) VALUES ($1,$2,$3)', [username.toLowerCase(), nom, await bcrypt.hash(mdp, 10)]); }
  catch (e) { return e.code === '23505' ? bad(res, 409, 'Identifiant déjà pris.') : Promise.reject(e); }
  res.json({ ok: true });
}));
app.post('/api/connexion', h(async (req, res) => {
  if (bloque(req.ip)) return bad(res, 429, 'Trop de tentatives. Réessaie dans 15 minutes.');
  const b = req.body || {};
  const m = (await pool.query('SELECT * FROM exa_comptes WHERE username=$1', [txt(b.username, 24).toLowerCase()])).rows[0];
  if (!m || !(await bcrypt.compare(String(b.mot_de_passe || ''), m.mdp_hash))) { echec(req.ip); return bad(res, 401, 'Identifiant ou mot de passe incorrect.'); }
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
  const en_attente = req.compte && niv(req.compte) >= 2 ? (await pool.query("SELECT COUNT(*)::int AS n FROM exa_comptes WHERE statut='en_attente'")).rows[0].n : 0;
  res.json({ compte: req.compte, en_attente });
}));

app.use('/api', (req, res, next) => (req.compte ? next() : bad(res, 401, 'Connexion requise.')));

app.put('/api/moi', h(async (req, res) => {
  if (req.compte.admin) return bad(res, 403, 'Compte administrateur du hub : rien à modifier ici.');
  const b = req.body || {};
  const discord_id = String(b.discord_id || '').trim();
  if (discord_id && !/^\d{15,25}$/.test(discord_id)) return bad(res, 400, 'ID Discord invalide (15 à 25 chiffres).');
  await pool.query("UPDATE exa_comptes SET discord_id=$1, nom_rp=COALESCE(NULLIF($2,''),nom_rp) WHERE id=$3", [discord_id, txt(b.nom_rp, 40), req.compte.id]);
  if (b.mot_de_passe) {
    if (String(b.mot_de_passe).length < 8) return bad(res, 400, 'Mot de passe : 8 caractères minimum.');
    await pool.query('UPDATE exa_comptes SET mdp_hash=$1 WHERE id=$2', [await bcrypt.hash(String(b.mot_de_passe), 10), req.compte.id]);
  }
  res.json({ ok: true });
}));

/* ----- Responsable : comptes et journal ----- */
app.get('/api/comptes', need(2), h(async (req, res) => {
  res.json((await pool.query('SELECT id, username, nom_rp, role, statut, discord_id IS NOT NULL AND discord_id <> \'\' AS discord, cree_le, derniere_connexion FROM exa_comptes ORDER BY (statut=\'en_attente\') DESC, cree_le DESC')).rows);
}));
app.put('/api/comptes/:id', need(2), h(async (req, res) => {
  const b = req.body || {}, id = Number(req.params.id);
  if (!id || (req.compte.id === id)) return bad(res, 400, 'Tu ne peux pas modifier ton propre compte ici.');
  const statut = ['actif', 'refuse', 'suspendu'].includes(b.statut) ? b.statut : null;
  const role = ROLES[b.role] ? b.role : null;
  if (!statut && !role) return bad(res, 400, 'Rien à modifier.');
  const r = await pool.query('UPDATE exa_comptes SET statut=COALESCE($2,statut), role=COALESCE($3,role) WHERE id=$1 RETURNING nom_rp', [id, statut, role]);
  if (!r.rows[0]) return bad(res, 404, 'Compte introuvable.');
  await log(req, 'compte_modifie', `${r.rows[0].nom_rp} : ${statut || ''} ${role || ''}`.trim());
  res.json({ ok: true });
}));
app.get('/api/activite', need(2), h(async (req, res) => res.json((await pool.query('SELECT nom, action, detail, cree_le FROM exa_activite ORDER BY id DESC LIMIT 100')).rows)));

/* ----- Copies ----- */
const MIS = ['envoye', 'commence', 'soumis', 'corrige'];
app.get('/api/copies', h(async (req, res) => {
  const examenId = Number.parseInt(req.query.examen_id, 10);
  const statut = MIS.includes(req.query.statut) ? req.query.statut : null;
  const { rows } = await pool.query(
    `SELECT id, examen_id, titre, candidat_nom, statut, expire_le, envoye_le, commence_le, soumis_le, note_finale, note_max, mention, resultat_rendu, dm_envoye, seuil, envoye_par_nom,
            (statut IN ('envoye','commence') AND expire_le < now()) AS expiree
     FROM exa_copies WHERE ($1::int IS NULL OR examen_id=$1) AND ($2::text IS NULL OR statut=$2)
     ORDER BY CASE statut WHEN 'soumis' THEN 0 WHEN 'commence' THEN 1 WHEN 'envoye' THEN 2 ELSE 3 END, envoye_le DESC LIMIT 500`,
    [Number.isInteger(examenId) ? examenId : null, statut]);
  res.json(rows);
}));
async function copie(req, res) {
  const c = (await pool.query('SELECT * FROM exa_copies WHERE id=$1', [Number.parseInt(req.params.id, 10) || 0])).rows[0];
  if (!c) bad(res, 404, 'Copie introuvable.');
  return c;
}
app.get('/api/copies/:id', h(async (req, res) => {
  const c = await copie(req, res); if (!c) return;
  res.json({ ...c, lien: lien(req, c.token), expiree: ['envoye', 'commence'].includes(c.statut) && new Date(c.expire_le) < new Date() });
}));
app.post('/api/copies/:id/corriger', h(async (req, res) => {
  const c = await copie(req, res); if (!c) return;
  if (!['soumis', 'corrige'].includes(c.statut)) return bad(res, 409, "Cette copie n'a pas encore été rendue.");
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
       statut=CASE WHEN $9 THEN 'corrige' ELSE statut END, resultat_rendu=(resultat_rendu OR $9) WHERE id=$1 RETURNING *`,
    [c.id, JSON.stringify(notes), JSON.stringify(commentaires), mention, commentaire, noteFinale, noteMax, req.compte.id || null, rendre]);
  let dm = null;
  if (rendre) {
    dm = (await prevenir(c, `✅ **Résultat de ton examen « ${c.titre} »**\nNote : **${noteFinale}/${noteMax}** — ${mention}${commentaire ? `\n> ${commentaire.slice(0, 500)}` : ''}\nDétail : ${lien(req, c.token)}`)).success;
  }
  await log(req, rendre ? 'resultat_rendu' : 'copie_corrigee', `${c.titre} — ${c.candidat_nom}${rendre ? ` (${noteFinale}/${noteMax}, ${mention})` : ''}`);
  res.json({ copie: rows[0], dm });
}));
app.post('/api/copies/:id/retirer-resultat', h(async (req, res) => {
  const c = await copie(req, res); if (!c) return;
  await pool.query("UPDATE exa_copies SET resultat_rendu=FALSE, statut='soumis' WHERE id=$1 AND statut='corrige'", [c.id]);
  await log(req, 'resultat_retire', `${c.titre} — ${c.candidat_nom}`);
  res.json({ ok: true });
}));
app.post('/api/copies/:id/renvoyer', h(async (req, res) => {
  const c = await copie(req, res); if (!c) return;
  if (!['envoye', 'commence'].includes(c.statut) || new Date(c.expire_le) < new Date()) return bad(res, 409, "Ce lien n'est plus actif.");
  const dm = await prevenir(c, `📜 **Rappel — examen « ${c.titre} »**\nTon lien personnel : ${lien(req, c.token)}\nValable jusqu'au ${L.dateFr(c.expire_le)}.`);
  if (dm.success) await pool.query('UPDATE exa_copies SET dm_envoye=TRUE WHERE id=$1', [c.id]);
  res.json({ dm: dm.success, raison: dm.success ? null : dm.reason });
}));
app.patch('/api/copies/:id/expiration', h(async (req, res) => { // jours = 0 : révoque le lien
  const c = await copie(req, res); if (!c) return;
  if (!['envoye', 'commence'].includes(c.statut)) return bad(res, 409, 'Cette copie est déjà rendue.');
  const jours = Number.parseInt((req.body || {}).jours, 10);
  if (!Number.isInteger(jours) || jours < 0 || jours > 60) return bad(res, 400, 'Durée invalide (0 à 60 jours).');
  await pool.query("UPDATE exa_copies SET expire_le = now() + ($2 || ' days')::interval WHERE id=$1", [c.id, String(jours)]);
  await log(req, jours ? 'lien_prolonge' : 'lien_revoque', `${c.titre} — ${c.candidat_nom}`);
  res.json({ ok: true });
}));
app.delete('/api/copies/:id', h(async (req, res) => {
  const c = await copie(req, res); if (!c) return;
  if (niv(req.compte) < 2 && c.envoye_par !== req.compte.id) return bad(res, 403, 'Seul son expéditeur ou un responsable peut supprimer cette copie.');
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
  doc.fontSize(11).fillColor('gray').text(`Candidat : ${c.candidat_nom}`);
  doc.text(`Envoyé le ${L.dateFr(c.envoye_le)}${c.soumis_le ? ` · rendu le ${L.dateFr(c.soumis_le)}` : ''}`);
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

/* ----- Examens ----- */
function lireExamen(b) {
  b = b || {};
  const titre = txt(b.titre, 150);
  if (!titre) return { error: 'Le titre est obligatoire.' };
  let duree = null;
  if (b.duree_min !== null && b.duree_min !== undefined && b.duree_min !== '') {
    duree = Number.parseInt(b.duree_min, 10);
    if (!Number.isInteger(duree) || duree < 1 || duree > 600) return { error: 'La durée doit être entre 1 et 600 minutes.' };
  }
  const seuil = Number.parseInt(b.seuil, 10);
  if (!Number.isInteger(seuil) || seuil < 0 || seuil > 100) return { error: 'Le seuil de réussite doit être entre 0 et 100 %.' };
  const q = L.nettoyerQuestions(b.questions);
  if (q.error) return { error: q.error };
  return { d: { titre, description: txt(b.description, 2000), duree, seuil, melanger: !!b.melanger, actif: b.actif !== false, questions: q.questions } };
}
app.get('/api/candidats-recents', h(async (req, res) => {
  res.json((await pool.query(`SELECT DISTINCT ON (lower(candidat_nom)) candidat_nom AS nom, candidat_discord_id AS discord_id FROM exa_copies ORDER BY lower(candidat_nom), envoye_le DESC LIMIT 200`)).rows);
}));
app.get('/api/stats', h(async (req, res) => {
  const r = (await pool.query(`SELECT COUNT(*) FILTER (WHERE statut='soumis')::int AS a_corriger, COUNT(*) FILTER (WHERE statut IN ('envoye','commence'))::int AS en_attente,
    COUNT(*) FILTER (WHERE statut='corrige')::int AS corrigees, (SELECT COUNT(*)::int FROM exa_examens WHERE actif) AS examens FROM exa_copies`)).rows[0];
  res.json(r);
}));
app.get('/api/examens', h(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT e.id, e.titre, e.description, e.duree_min, e.seuil, e.melanger, e.actif, e.questions, e.maj_le, e.cree_par_nom,
       (SELECT COUNT(*)::int FROM exa_copies c WHERE c.examen_id=e.id) AS nb_copies,
       (SELECT COUNT(*)::int FROM exa_copies c WHERE c.examen_id=e.id AND c.statut='soumis') AS a_corriger
     FROM exa_examens e ORDER BY e.actif DESC, e.maj_le DESC`);
  res.json(rows.map(({ questions, ...e }) => ({ ...e, nb_questions: questions.length, total_points: L.totalPoints(questions) })));
}));
app.get('/api/examens/:id', h(async (req, res) => {
  const e = (await pool.query('SELECT * FROM exa_examens WHERE id=$1', [Number.parseInt(req.params.id, 10) || 0])).rows[0];
  return e ? res.json(e) : bad(res, 404, 'Examen introuvable.');
}));
app.post('/api/examens', h(async (req, res) => {
  const r = lireExamen(req.body); if (r.error) return bad(res, 400, r.error);
  const d = r.d;
  const e = (await pool.query(`INSERT INTO exa_examens (titre, description, duree_min, seuil, melanger, actif, questions, cree_par, cree_par_nom) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) RETURNING *`,
    [d.titre, d.description, d.duree, d.seuil, d.melanger, d.actif, JSON.stringify(d.questions), req.compte.id || null, req.compte.nom_rp])).rows[0];
  await log(req, 'examen_cree', d.titre);
  res.status(201).json(e);
}));
app.put('/api/examens/:id', h(async (req, res) => {
  const r = lireExamen(req.body); if (r.error) return bad(res, 400, r.error);
  const d = r.d;
  const e = (await pool.query(`UPDATE exa_examens SET titre=$2, description=$3, duree_min=$4, seuil=$5, melanger=$6, actif=$7, questions=$8::jsonb, maj_le=now() WHERE id=$1 RETURNING *`,
    [Number.parseInt(req.params.id, 10) || 0, d.titre, d.description, d.duree, d.seuil, d.melanger, d.actif, JSON.stringify(d.questions)])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  await log(req, 'examen_modifie', d.titre);
  res.json(e);
}));
app.delete('/api/examens/:id', h(async (req, res) => {
  const e = (await pool.query('SELECT titre, cree_par FROM exa_examens WHERE id=$1', [Number.parseInt(req.params.id, 10) || 0])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  if (niv(req.compte) < 2 && e.cree_par !== req.compte.id) return bad(res, 403, 'Seul son auteur ou un responsable peut supprimer cet examen.');
  await pool.query('DELETE FROM exa_examens WHERE id=$1', [Number.parseInt(req.params.id, 10)]); // les copies déjà envoyées sont conservées
  await log(req, 'examen_supprime', e.titre);
  res.json({ ok: true });
}));
app.post('/api/examens/:id/dupliquer', h(async (req, res) => {
  const e = (await pool.query(`INSERT INTO exa_examens (titre, description, duree_min, seuil, melanger, actif, questions, cree_par, cree_par_nom)
    SELECT LEFT(titre || ' (copie)', 150), description, duree_min, seuil, melanger, TRUE, questions, $2, $3 FROM exa_examens WHERE id=$1 RETURNING *`,
    [Number.parseInt(req.params.id, 10) || 0, req.compte.id || null, req.compte.nom_rp])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  await log(req, 'examen_cree', e.titre);
  res.status(201).json(e);
}));

// Envoi direct : un lien personnel par candidat, envoyé en DM Discord si son ID est connu.
app.post('/api/examens/:id/envoyer', h(async (req, res) => {
  const e = (await pool.query('SELECT * FROM exa_examens WHERE id=$1', [Number.parseInt(req.params.id, 10) || 0])).rows[0];
  if (!e) return bad(res, 404, 'Examen introuvable.');
  if (!e.actif) return bad(res, 409, 'Cet examen est archivé.');
  const liste = Array.isArray(req.body.candidats) ? req.body.candidats.slice(0, 50) : [];
  if (!liste.length) return bad(res, 400, 'Ajoute au moins un candidat.');
  const jours = Math.min(60, Math.max(1, Number.parseInt(req.body.expire_jours, 10) || 7));
  const mot = txt(req.body.message, 500);
  const expireLe = new Date(Date.now() + jours * 86400000);
  const copies = [];
  for (const it of liste) {
    const nom = txt(it && it.nom, 120);
    if (!nom) { copies.push({ nom: '—', ok: false, raison: 'Nom manquant.' }); continue; }
    const discordId = String((it && it.discord_id) || '').trim();
    if (discordId && !/^\d{15,25}$/.test(discordId)) { copies.push({ nom, ok: false, raison: 'ID Discord invalide (15 à 25 chiffres).' }); continue; }
    const token = L.genToken();
    const ins = (await pool.query(
      `INSERT INTO exa_copies (examen_id, titre, description, duree_min, seuil, melanger, questions, token, candidat_nom, candidat_discord_id, expire_le, envoye_par, envoye_par_nom, note_max)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [e.id, e.titre, e.description, e.duree_min, e.seuil, e.melanger, JSON.stringify(e.questions), token, nom, discordId, expireLe, req.compte.id || null, req.compte.nom_rp, L.totalPoints(e.questions)])).rows[0];
    const url = lien(req, token);
    let dm = { success: false, reason: 'id_discord_absent' };
    if (discordId) {
      dm = await discord.envoyerDM(discordId, `📜 **Examen — ${e.titre}**\nBonjour ${nom}, un examen t'attend.${e.duree_min ? ` Tu auras ${e.duree_min} min dès que tu commences.` : ''}\nLien personnel (ne le partage pas) : ${url}\nValable jusqu'au ${L.dateFr(expireLe)}.${mot ? `\n\n${mot}` : ''}`);
      if (dm.success) await pool.query('UPDATE exa_copies SET dm_envoye=TRUE WHERE id=$1', [ins.id]);
    }
    copies.push({ id: ins.id, nom, ok: true, lien: url, dm: dm.success, raison: dm.success ? null : dm.reason });
  }
  await log(req, 'examen_envoye', `${e.titre} → ${copies.filter((c) => c.ok).length} candidat(s)`);
  res.status(201).json({ copies });
}));

app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => { console.error('[examens]', err.message); bad(res, 500, 'Erreur serveur.'); });

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS exa_comptes (id SERIAL PRIMARY KEY, username TEXT UNIQUE NOT NULL, nom_rp TEXT NOT NULL, mdp_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'examinateur', statut TEXT NOT NULL DEFAULT 'en_attente', discord_id TEXT DEFAULT '', cree_le TIMESTAMPTZ DEFAULT now(), derniere_connexion TIMESTAMPTZ);
    CREATE TABLE IF NOT EXISTS exa_examens (id SERIAL PRIMARY KEY, titre TEXT NOT NULL, description TEXT DEFAULT '', duree_min INT, seuil INT NOT NULL DEFAULT 50,
      melanger BOOLEAN NOT NULL DEFAULT FALSE, actif BOOLEAN NOT NULL DEFAULT TRUE, questions JSONB NOT NULL DEFAULT '[]', cree_par INT, cree_par_nom TEXT DEFAULT '',
      cree_le TIMESTAMPTZ DEFAULT now(), maj_le TIMESTAMPTZ DEFAULT now());
    CREATE TABLE IF NOT EXISTS exa_copies (id SERIAL PRIMARY KEY, examen_id INT REFERENCES exa_examens(id) ON DELETE SET NULL, titre TEXT NOT NULL, description TEXT DEFAULT '',
      duree_min INT, seuil INT NOT NULL DEFAULT 50, melanger BOOLEAN NOT NULL DEFAULT FALSE, questions JSONB NOT NULL DEFAULT '[]', token TEXT UNIQUE NOT NULL,
      candidat_nom TEXT NOT NULL, candidat_discord_id TEXT DEFAULT '', statut TEXT NOT NULL DEFAULT 'envoye', expire_le TIMESTAMPTZ NOT NULL,
      envoye_par INT, envoye_par_nom TEXT DEFAULT '', envoye_le TIMESTAMPTZ NOT NULL DEFAULT now(), commence_le TIMESTAMPTZ, soumis_le TIMESTAMPTZ,
      reponses JSONB NOT NULL DEFAULT '{}', notes JSONB NOT NULL DEFAULT '{}', commentaires JSONB NOT NULL DEFAULT '{}', note_finale NUMERIC(6,1), note_max NUMERIC(6,1),
      mention TEXT DEFAULT '', commentaire TEXT DEFAULT '', corrige_par INT, corrige_le TIMESTAMPTZ, resultat_rendu BOOLEAN NOT NULL DEFAULT FALSE, dm_envoye BOOLEAN NOT NULL DEFAULT FALSE);
    CREATE INDEX IF NOT EXISTS idx_exa_copies_examen ON exa_copies(examen_id, statut);
    CREATE TABLE IF NOT EXISTS exa_activite (id SERIAL PRIMARY KEY, nom TEXT, action TEXT NOT NULL, detail TEXT DEFAULT '', cree_le TIMESTAMPTZ DEFAULT now());`);
}

module.exports = { app, init };
