const express = require('express');
const pool = require('../config/db');
const { requireAuth, requirePole } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { envoyerDM } = require('../utils/discordNotifier');
const U = require('../utils/examens');

// Pôle Instruction — côté examinateurs : modèles d'examens, envoi direct aux candidats, correction.
// (Le candidat passe l'examen via son lien personnel : voir examen-public.routes.js.)
const router = express.Router();
const inst = [requireAuth, requirePole('Instruction')];

const h = (tag, fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) { console.error(tag, err); res.status(500).json({ error: 'Erreur serveur.' }); }
};
const baseUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '') + '/police-suna';
const lien = (req, token) => `${baseUrl(req)}/examen.html?t=${token}`;
const moi = (req) => req.session.user;

// DM au candidat de la copie (ID Discord figé à l'envoi). Best-effort : ne lève jamais.
const prevenir = async (c, message) => (c.candidat_discord_id ? envoyerDM(c.candidat_discord_id, message) : { success: false, reason: 'id_discord_absent' });

function lireExamen(b) {
  const titre = U.texte(b.titre, 150);
  if (!titre) return { error: 'Le titre est obligatoire.' };
  let duree = null;
  if (b.duree_min !== null && b.duree_min !== undefined && b.duree_min !== '') {
    duree = parseInt(b.duree_min, 10);
    if (!Number.isInteger(duree) || duree < 1 || duree > 600) return { error: 'La durée doit être entre 1 et 600 minutes.' };
  }
  const seuil = parseInt(b.seuil, 10);
  if (!Number.isInteger(seuil) || seuil < 0 || seuil > 100) return { error: 'Le seuil de réussite doit être entre 0 et 100 %.' };
  const q = U.nettoyerQuestions(b.questions);
  if (q.error) return { error: q.error };
  return { data: { titre, description: U.texte(b.description, 2000), duree, seuil, melanger: !!b.melanger, actif: b.actif !== false, questions: q.questions } };
}

// ---------- Candidats possibles (comptes approuvés) ----------
router.get('/candidats', ...inst, h('[examens/candidats]', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, username, nom_complet, matricule, (discord_id IS NOT NULL AND discord_id <> '') AS discord
     FROM users WHERE statut = 'approuve' ORDER BY username`
  );
  res.json({ candidats: rows });
}));

// ---------- Copies ----------
router.get('/copies', ...inst, h('[examens/copies]', async (req, res) => {
  const examenId = req.query.examen_id ? parseInt(req.query.examen_id, 10) : null;
  const statut = ['envoye', 'commence', 'soumis', 'corrige'].includes(req.query.statut) ? req.query.statut : null;
  const { rows } = await pool.query(
    `SELECT c.id, c.examen_id, c.titre, c.candidat_nom, c.candidat_user_id, c.statut, c.expire_le, c.envoye_le, c.commence_le,
            c.soumis_le, c.note_finale, c.note_max, c.mention, c.resultat_rendu, c.dm_envoye, c.seuil,
            (c.statut IN ('envoye','commence') AND c.expire_le < now()) AS expiree, u.username AS envoye_par_username
     FROM examen_copies c LEFT JOIN users u ON u.id = c.envoye_par
     WHERE ($1::int IS NULL OR c.examen_id = $1) AND ($2::text IS NULL OR c.statut = $2)
     ORDER BY CASE c.statut WHEN 'soumis' THEN 0 WHEN 'commence' THEN 1 WHEN 'envoye' THEN 2 ELSE 3 END, c.envoye_le DESC
     LIMIT 500`,
    [Number.isInteger(examenId) ? examenId : null, statut]
  );
  res.json({ copies: rows });
}));

async function chargerCopie(req, res) {
  const { rows } = await pool.query('SELECT * FROM examen_copies WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!rows[0]) { res.status(404).json({ error: 'Copie introuvable.' }); return null; }
  return rows[0];
}

router.get('/copies/:id', ...inst, h('[examens/copie]', async (req, res) => {
  const c = await chargerCopie(req, res); if (!c) return;
  res.json({ copie: { ...c, lien: lien(req, c.token), expiree: ['envoye', 'commence'].includes(c.statut) && new Date(c.expire_le) < new Date() } });
}));

router.post('/copies/:id/corriger', ...inst, h('[examens/corriger]', async (req, res) => {
  const c = await chargerCopie(req, res); if (!c) return;
  if (!['soumis', 'corrige'].includes(c.statut)) return res.status(409).json({ error: "Cette copie n'a pas encore été soumise." });
  const rendre = !!req.body.rendre;
  if (c.resultat_rendu && !rendre) return res.status(409).json({ error: 'Résultat déjà rendu : mets-le à jour, ou retire-le avant de modifier la correction.' });

  const notes = {}; const commentaires = {};
  for (const q of c.questions) {
    const n = req.body.notes ? req.body.notes[q.id] : undefined;
    if (n !== undefined && n !== null && n !== '') {
      const x = Number(n);
      if (!Number.isFinite(x) || x < 0 || x > q.points) return res.status(400).json({ error: `Note invalide pour « ${q.enonce.slice(0, 40)} » (de 0 à ${q.points}).` });
      notes[q.id] = Math.round(x * 2) / 2;
    }
    const cm = U.texte(req.body.commentaires ? req.body.commentaires[q.id] : '', 1000);
    if (cm) commentaires[q.id] = cm;
  }
  const mention = U.MENTIONS.includes(req.body.mention) ? req.body.mention : '';
  const commentaire = U.texte(req.body.commentaire, 2000);
  if (rendre) {
    if (!mention) return res.status(400).json({ error: 'Choisis une mention avant de rendre le résultat.' });
    const sans = c.questions.filter((q) => notes[q.id] === undefined).length;
    if (sans) return res.status(400).json({ error: `Il reste ${sans} question(s) sans note.` });
  }
  const noteFinale = U.somme(Object.values(notes));
  const noteMax = U.totalPoints(c.questions);
  const { rows } = await pool.query(
    `UPDATE examen_copies SET notes=$2::jsonb, commentaires=$3::jsonb, mention=$4, commentaire=$5, note_finale=$6, note_max=$7,
       corrige_par=$8, corrige_le=now(), statut=CASE WHEN $9 THEN 'corrige' ELSE statut END, resultat_rendu=(resultat_rendu OR $9)
     WHERE id=$1 RETURNING *`,
    [c.id, JSON.stringify(notes), JSON.stringify(commentaires), mention, commentaire, noteFinale, noteMax, moi(req).id, rendre]
  );
  let dm = null;
  if (rendre) {
    const msg = `✅ **Résultat de ton examen « ${c.titre} »**\nNote : **${noteFinale}/${noteMax}** — ${mention}${commentaire ? `\n> ${commentaire.slice(0, 500)}` : ''}\nDétail : ${lien(req, c.token)}`;
    dm = (await prevenir(c, msg)).success;
  }
  await logActivity(moi(req).id, moi(req).username, rendre ? 'resultat_rendu' : 'copie_modifiee', `${c.titre} — ${c.candidat_nom}${rendre ? ` (${noteFinale}/${noteMax}, ${mention})` : ''}`);
  res.json({ copie: rows[0], dm });
}));

router.post('/copies/:id/retirer-resultat', ...inst, h('[examens/retirer]', async (req, res) => {
  const c = await chargerCopie(req, res); if (!c) return;
  await pool.query("UPDATE examen_copies SET resultat_rendu=FALSE, statut='soumis' WHERE id=$1 AND statut='corrige'", [c.id]);
  await logActivity(moi(req).id, moi(req).username, 'copie_modifiee', `Résultat retiré : ${c.titre} — ${c.candidat_nom}`);
  res.json({ ok: true });
}));

router.post('/copies/:id/renvoyer', ...inst, h('[examens/renvoyer]', async (req, res) => {
  const c = await chargerCopie(req, res); if (!c) return;
  if (!['envoye', 'commence'].includes(c.statut) || new Date(c.expire_le) < new Date()) return res.status(409).json({ error: 'Ce lien n\'est plus actif.' });
  const dm = await prevenir(c, `📜 **Rappel — examen « ${c.titre} »**\nTon lien personnel : ${lien(req, c.token)}\nValable jusqu'au ${U.dateFr(c.expire_le)}.`);
  if (dm.success) await pool.query('UPDATE examen_copies SET dm_envoye=TRUE WHERE id=$1', [c.id]);
  res.json({ dm: dm.success, raison: dm.success ? null : dm.reason });
}));

// jours = 0 : révoque le lien ; sinon prolonge (ou rouvre) pour N jours à partir de maintenant.
router.patch('/copies/:id/expiration', ...inst, h('[examens/expiration]', async (req, res) => {
  const c = await chargerCopie(req, res); if (!c) return;
  if (!['envoye', 'commence'].includes(c.statut)) return res.status(409).json({ error: 'Cette copie est déjà rendue.' });
  const jours = parseInt(req.body.jours, 10);
  if (!Number.isInteger(jours) || jours < 0 || jours > 60) return res.status(400).json({ error: 'Durée invalide (0 à 60 jours).' });
  await pool.query(`UPDATE examen_copies SET expire_le = now() + ($2 || ' days')::interval WHERE id=$1`, [c.id, String(jours)]);
  await logActivity(moi(req).id, moi(req).username, 'copie_modifiee', `${jours === 0 ? 'Lien révoqué' : `Lien prolongé de ${jours} j`} : ${c.titre} — ${c.candidat_nom}`);
  res.json({ ok: true });
}));

router.delete('/copies/:id', ...inst, h('[examens/copie-delete]', async (req, res) => {
  const c = await chargerCopie(req, res); if (!c) return;
  await pool.query('DELETE FROM examen_copies WHERE id=$1', [c.id]);
  await logActivity(moi(req).id, moi(req).username, 'copie_modifiee', `Copie supprimée : ${c.titre} — ${c.candidat_nom}`);
  res.json({ ok: true });
}));

router.get('/copies/:id/pdf', ...inst, h('[examens/pdf]', async (req, res) => {
  const c = await chargerCopie(req, res); if (!c) return;
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ margin: 50 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="copie-${c.id}.pdf"`);
  doc.pipe(res);
  doc.fontSize(18).text('POLICE DE SUNAGAKURE — PÔLE INSTRUCTION', { align: 'center' });
  doc.moveDown();
  doc.fontSize(14).text(c.titre);
  doc.fontSize(11).fillColor('gray').text(`Candidat : ${c.candidat_nom}`);
  doc.text(`Envoyé le ${U.dateFr(c.envoye_le)}${c.soumis_le ? ` · rendu le ${U.dateFr(c.soumis_le)}` : ''}`);
  doc.fillColor('black').moveDown(0.5);
  if (c.note_finale !== null) {
    doc.fontSize(13).text(`Note : ${Number(c.note_finale)} / ${Number(c.note_max)}${c.mention ? ` — ${c.mention}` : ''}`);
    if (c.commentaire) doc.fontSize(10).fillColor('gray').text(c.commentaire).fillColor('black');
  }
  doc.moveDown();
  c.questions.forEach((q, i) => {
    const obtenu = c.notes[q.id];
    doc.fontSize(11).text(`${i + 1}. ${q.enonce}`);
    doc.fontSize(10).fillColor('gray').text(`Réponse : ${U.texteReponse(q, c.reponses[q.id]) || '—'}`);
    doc.text(`Points : ${obtenu === undefined ? '—' : obtenu} / ${q.points}`);
    if (c.commentaires[q.id]) doc.text(`Commentaire : ${c.commentaires[q.id]}`);
    doc.fillColor('black').moveDown(0.6);
  });
  doc.fontSize(8).fillColor('gray').text(`Document généré le ${new Date().toLocaleDateString('fr-FR')} — Force de Police de Sunagakure`, { align: 'center' });
  doc.end();
}));

// ---------- Modèles d'examens ----------
router.get('/', ...inst, h('[examens/list]', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT e.id, e.titre, e.description, e.duree_min, e.seuil, e.melanger, e.actif, e.questions, e.updated_at,
            (SELECT COUNT(*)::int FROM examen_copies c WHERE c.examen_id = e.id) AS nb_copies,
            (SELECT COUNT(*)::int FROM examen_copies c WHERE c.examen_id = e.id AND c.statut = 'soumis') AS a_corriger
     FROM examens e ORDER BY e.actif DESC, e.updated_at DESC`
  );
  res.json({ examens: rows.map(({ questions, ...e }) => ({ ...e, nb_questions: questions.length, total_points: U.totalPoints(questions) })) });
}));

router.get('/:id', ...inst, h('[examens/get]', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM examens WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!rows[0]) return res.status(404).json({ error: 'Examen introuvable.' });
  res.json({ examen: rows[0] });
}));

router.post('/', ...inst, h('[examens/create]', async (req, res) => {
  const r = lireExamen(req.body); if (r.error) return res.status(400).json({ error: r.error });
  const d = r.data;
  const { rows } = await pool.query(
    `INSERT INTO examens (titre, description, duree_min, seuil, melanger, actif, questions, cree_par) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8) RETURNING *`,
    [d.titre, d.description, d.duree, d.seuil, d.melanger, d.actif, JSON.stringify(d.questions), moi(req).id]
  );
  await logActivity(moi(req).id, moi(req).username, 'examen_cree', d.titre);
  res.status(201).json({ examen: rows[0] });
}));

router.put('/:id', ...inst, h('[examens/update]', async (req, res) => {
  const r = lireExamen(req.body); if (r.error) return res.status(400).json({ error: r.error });
  const d = r.data;
  const { rows } = await pool.query(
    `UPDATE examens SET titre=$2, description=$3, duree_min=$4, seuil=$5, melanger=$6, actif=$7, questions=$8::jsonb, updated_at=now() WHERE id=$1 RETURNING *`,
    [parseInt(req.params.id, 10) || 0, d.titre, d.description, d.duree, d.seuil, d.melanger, d.actif, JSON.stringify(d.questions)]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Examen introuvable.' });
  await logActivity(moi(req).id, moi(req).username, 'examen_modifie', d.titre);
  res.json({ examen: rows[0] });
}));

router.delete('/:id', ...inst, h('[examens/delete]', async (req, res) => {
  const { rows } = await pool.query('DELETE FROM examens WHERE id = $1 RETURNING titre', [parseInt(req.params.id, 10) || 0]);
  if (!rows[0]) return res.status(404).json({ error: 'Examen introuvable.' });
  await logActivity(moi(req).id, moi(req).username, 'examen_supprime', rows[0].titre); // les copies déjà envoyées sont conservées
  res.json({ ok: true });
}));

router.post('/:id/dupliquer', ...inst, h('[examens/dupliquer]', async (req, res) => {
  const { rows } = await pool.query(
    `INSERT INTO examens (titre, description, duree_min, seuil, melanger, actif, questions, cree_par)
     SELECT LEFT(titre || ' (copie)', 150), description, duree_min, seuil, melanger, TRUE, questions, $2 FROM examens WHERE id = $1 RETURNING *`,
    [parseInt(req.params.id, 10) || 0, moi(req).id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Examen introuvable.' });
  await logActivity(moi(req).id, moi(req).username, 'examen_cree', rows[0].titre);
  res.status(201).json({ examen: rows[0] });
}));

// ---------- Envoi direct aux candidats ----------
// Chaque candidat reçoit un lien personnel (sans compte) ; si on connaît son ID Discord, le bot le lui envoie en DM.
router.post('/:id/envoyer', ...inst, h('[examens/envoyer]', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM examens WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  const e = rows[0];
  if (!e) return res.status(404).json({ error: 'Examen introuvable.' });
  if (!e.actif) return res.status(409).json({ error: 'Cet examen est archivé.' });
  const liste = Array.isArray(req.body.candidats) ? req.body.candidats.slice(0, 50) : [];
  if (!liste.length) return res.status(400).json({ error: 'Choisis au moins un candidat.' });
  const jours = Math.min(60, Math.max(1, parseInt(req.body.expire_jours, 10) || 7));
  const mot = U.texte(req.body.message, 500);
  const expire = new Date(Date.now() + jours * 86400000);
  const copies = [];

  for (const item of liste) {
    let nom; let userId = null; let discord = '';
    if (item && item.user_id) {
      const { rows: ur } = await pool.query("SELECT id, username, nom_complet, discord_id FROM users WHERE id = $1 AND statut = 'approuve'", [parseInt(item.user_id, 10) || 0]);
      if (!ur[0]) { copies.push({ nom: `Compte #${item.user_id}`, ok: false, raison: 'Compte introuvable.' }); continue; }
      nom = ur[0].nom_complet || ur[0].username; userId = ur[0].id; discord = ur[0].discord_id || '';
    } else {
      nom = U.texte(item && item.nom, 120);
      if (!nom) { copies.push({ nom: '—', ok: false, raison: 'Nom manquant.' }); continue; }
      discord = String((item && item.discord_id) || '').trim();
      if (discord && !/^\d{15,25}$/.test(discord)) { copies.push({ nom, ok: false, raison: 'ID Discord invalide (15 à 25 chiffres).' }); continue; }
    }
    const token = U.genToken();
    const { rows: ins } = await pool.query(
      `INSERT INTO examen_copies (examen_id, titre, description, duree_min, seuil, melanger, questions, token, candidat_nom, candidat_user_id,
         candidat_discord_id, expire_le, envoye_par, note_max)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [e.id, e.titre, e.description, e.duree_min, e.seuil, e.melanger, JSON.stringify(e.questions), token, nom, userId, discord, expire, moi(req).id, U.totalPoints(e.questions)]
    );
    const url = lien(req, token);
    let dm = { success: false, reason: 'id_discord_absent' };
    if (discord) {
      dm = await envoyerDM(discord,
        `📜 **Examen — ${e.titre}**\nBonjour ${nom}, la Police de Suna t'invite à passer cet examen.${e.duree_min ? ` Tu auras ${e.duree_min} min dès que tu commences.` : ''}\nLien personnel (ne le partage pas) : ${url}\nValable jusqu'au ${U.dateFr(expire)}.${mot ? `\n\n${mot}` : ''}`);
      if (dm.success) await pool.query('UPDATE examen_copies SET dm_envoye=TRUE WHERE id=$1', [ins[0].id]);
    }
    copies.push({ id: ins[0].id, nom, ok: true, lien: url, dm: dm.success, raison: dm.success ? null : dm.reason });
  }
  await logActivity(moi(req).id, moi(req).username, 'examen_envoye', `${e.titre} → ${copies.filter((c) => c.ok).length} candidat(s)`);
  res.status(201).json({ copies });
}));

module.exports = router;
