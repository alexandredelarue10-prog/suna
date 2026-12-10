const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (d) => new Date(d).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
const TYPES = [['unique', 'Choix unique'], ['multiple', 'Cases à cocher'], ['texte', 'Réponse courte'], ['paragraphe', 'Paragraphe']];
const ACTIONS = { examen_cree: 'Examen créé', examen_modifie: 'Examen modifié', examen_supprime: 'Examen supprimé', examen_envoye: 'Examen envoyé', copie_rendue: 'Copie rendue par un candidat', copie_corrigee: 'Correction enregistrée', resultat_rendu: 'Résultat rendu', resultat_retire: 'Résultat retiré', lien_prolonge: 'Lien prolongé', lien_revoque: 'Lien révoqué', copie_supprimee: 'Copie supprimée', compte_modifie: 'Compte modifié' };
let moi = null, enAttente = 0, apres = null, sale = false;

async function api(url, method, body) {
  const r = await fetch('api/' + url, { method: method || 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status === 401 && moi) { moi = null; boot(); } throw new Error(d.error || 'Erreur'); }
  return d;
}
const run = async (fn) => { try { await fn(); } catch (e) { alert(e.message); } };
const opts = (list, sel) => list.map(([v, l]) => `<option value="${v}" ${String(v) === String(sel) ? 'selected' : ''}>${esc(l)}</option>`).join('');
const resp = () => moi && moi.role === 'responsable';
function modal(html) { const m = $('#modal'); m.innerHTML = `<div class="card">${html}</div>`; m.hidden = false; }
const closeModal = () => { $('#modal').hidden = true; };
function statutInfo(c) {
  if (c.statut === 'corrige') return c.resultat_rendu ? ['Rendu', '#8fbf6a'] : ['Corrigé', '#a3a88c'];
  if (c.statut === 'soumis') return ['À corriger', '#e0b84c'];
  if (c.expiree) return ['Expiré', '#d4503c'];
  return c.statut === 'commence' ? ['En cours', '#6fa8dc'] : ['Envoyé', '#a3a88c'];
}
const pill = (c) => { const [l, col] = statutInfo(c); return `<span class="pill" style="--c:${col}">${l}</span>`; };
const motif = (r) => (r === 'id_discord_absent' ? 'aucun ID Discord connu' : r === 'bot_non_configure' || r === 'bot_non_connecte' ? 'le bot Discord n’est pas connecté' : 'le candidat n’accepte peut-être pas les messages privés');

/* ---------- Connexion ---------- */
function authView() {
  $('#top').innerHTML = '';
  $('#app').innerHTML = `<div class="card auth center"><div class="emb"></div><h1>Examens de Suna</h1><p class="mut">Espace des examinateurs</p>
    <div class="tabs"><button class="btn sm" data-act="tab" data-t="c" id="tc">Connexion</button><button class="btn sm ghost" data-act="tab" data-t="i" id="ti">Inscription</button></div>
    <div id="fc" style="text-align:left"><label>Identifiant</label><input id="u" autocomplete="username"><label>Mot de passe</label><input id="p" type="password" autocomplete="current-password"></div>
    <div id="fi" style="text-align:left" hidden><label>Identifiant</label><input id="iu" autocomplete="username"><label>Nom RP</label><input id="in"><label>Mot de passe (8 caractères min.)</label><input id="ip" type="password" autocomplete="new-password"></div>
    <div class="err" id="er"></div><button class="btn" data-act="valider" style="width:100%">Valider</button>
    <p class="mut" style="margin-top:12px">Un responsable doit valider ton inscription avant ta première connexion.</p></div>`;
}
let modeAuth = 'c';

/* ---------- Vues ---------- */
const VUES = {
  async accueil() {
    const [st, cp] = await Promise.all([api('stats'), api('copies?statut=soumis')]);
    return `<h1>Bonjour, ${esc(moi.nom_rp)}</h1>
      <div class="stats"><div class="card"><div class="stat">${st.a_corriger}</div><div class="mut">À corriger</div></div><div class="card"><div class="stat">${st.en_attente}</div><div class="mut">En attente du candidat</div></div>
      <div class="card"><div class="stat">${st.corrigees}</div><div class="mut">Corrigées</div></div><div class="card"><div class="stat">${st.examens}</div><div class="mut">Examens actifs</div></div></div>
      <div class="row" style="margin-bottom:14px"><a class="btn" href="#/editeur">+ Nouvel examen</a><a class="btn ghost" href="#/examens">Mes examens</a></div>
      <h2>Copies à corriger</h2>${tableCopies(cp) || '<p class="mut">Rien à corriger pour le moment.</p>'}`;
  },
  async examens() {
    const ex = await api('examens');
    return `<div class="row" style="margin-bottom:14px"><h1 style="margin:0">Examens</h1><span class="sp"></span><a class="btn" href="#/editeur">+ Nouvel examen</a></div>
      <div class="grid">${ex.map((e) => `<div class="card"><div class="row" style="margin-bottom:6px">${e.actif ? '' : '<span class="pill" style="--c:#a3a88c">Archivé</span>'}${e.a_corriger ? `<span class="pill" style="--c:#e0b84c">${e.a_corriger} à corriger</span>` : ''}</div>
        <h3>${esc(e.titre)}</h3><p class="mut">${esc((e.description || '').slice(0, 110))}</p>
        <p class="mut">${e.nb_questions} question(s) · ${e.total_points} pts · ${e.duree_min ? e.duree_min + ' min' : 'sans limite'} · seuil ${e.seuil} % · ${e.nb_copies} copie(s)<br>Par ${esc(e.cree_par_nom || '—')}</p>
        <div class="row"><button class="btn sm" data-act="envoyer" data-id="${e.id}" ${e.actif ? '' : 'disabled'}>Envoyer</button><a class="btn sm ghost" href="#/editeur/${e.id}">Modifier</a>
        <a class="btn sm ghost" href="#/copies?examen=${e.id}">Copies</a><button class="btn sm ghost" data-act="dupliquer" data-id="${e.id}">Dupliquer</button><button class="btn sm red" data-act="suppExamen" data-id="${e.id}">Supprimer</button></div></div>`).join('') || '<p class="mut">Aucun examen. Crée le premier avec « + Nouvel examen ».</p>'}</div>`;
  },
  async copies(a, q) {
    const f = q.get('f') || '', examen = q.get('examen') || '';
    const l = await api('copies' + (examen ? '?examen_id=' + encodeURIComponent(examen) : ''));
    const FL = { '': 'Toutes', soumis: 'À corriger', attente: 'Envoyées / en cours', corrige: 'Corrigées' };
    const ok = { '': () => true, soumis: (c) => c.statut === 'soumis', attente: (c) => ['envoye', 'commence'].includes(c.statut), corrige: (c) => c.statut === 'corrige' }[f] || (() => true);
    const base = '#/copies?' + (examen ? 'examen=' + encodeURIComponent(examen) + '&' : '');
    return `<h1>Copies</h1><div class="row" style="margin-bottom:14px">${Object.entries(FL).map(([k, v]) => `<a class="btn sm ${k === f ? '' : 'ghost'}" href="${base}f=${k}">${v}</a>`).join('')}</div>${tableCopies(l.filter(ok)) || '<p class="mut">Aucune copie.</p>'}`;
  },
  async editeur(a) {
    const id = a[1];
    ed = { titre: '', description: '', duree_min: null, seuil: 50, melanger: false, actif: true, questions: [] };
    edId = null;
    if (id) { ed = await api('examens/' + encodeURIComponent(id)); edId = id; }
    sale = false;
    apres = () => { renderQs(); };
    return `<div class="row" style="margin-bottom:6px"><h1 style="margin:0">${id ? 'Modifier l’examen' : 'Nouvel examen'}</h1></div><p class="mut"><a href="#/examens" style="color:var(--or)">← Retour aux examens</a></p>
      <div class="card"><label>Titre *</label><input id="f-titre" maxlength="150" value="${esc(ed.titre)}"><label>Consignes pour les candidats</label><textarea id="f-desc" maxlength="2000">${esc(ed.description)}</textarea>
        <div class="row"><div style="flex:1"><label>Durée (minutes)</label><input id="f-duree" type="number" min="1" max="600" placeholder="Sans limite" value="${ed.duree_min ?? ''}"></div><div style="flex:1"><label>Seuil de réussite (%)</label><input id="f-seuil" type="number" min="0" max="100" value="${ed.seuil}"></div></div>
        <div class="row"><label class="row" style="gap:8px"><input type="checkbox" id="f-mel" ${ed.melanger ? 'checked' : ''}> Mélanger questions et options pour chaque candidat</label><label class="row" style="gap:8px"><input type="checkbox" id="f-actif" ${ed.actif ? 'checked' : ''}> Actif (envoi possible)</label></div></div>
      <div class="row" style="margin:6px 0"><h2 style="margin:0">Questions</h2><span class="sp"></span><span class="mut" id="total"></span></div><div id="qs"></div>
      <div class="row" style="margin:10px 0 24px">${TYPES.map(([t, l]) => `<button class="btn sm ghost" data-act="addq" data-t="${t}">+ ${l}</button>`).join('')}</div>
      <div class="row" style="justify-content:flex-end"><a class="btn ghost" href="#/examens">Annuler</a><button class="btn ghost" data-act="saveEx">Enregistrer</button><button class="btn" data-act="saveSend">Enregistrer et envoyer</button></div>`;
  },
  async copie(a) {
    c = await api('copies/' + encodeURIComponent(a[1]));
    notes = { ...c.notes }; comm = { ...c.commentaires }; mention = c.mention || ''; commGen = c.commentaire || ''; mTouchee = !!c.mention;
    apres = () => { if (!attente()) majTotalCopie(); };
    return vueCopie();
  },
  async comptes() {
    const l = await api('comptes');
    const ST = { en_attente: ['En attente', '#e0b84c'], actif: ['Actif', '#8fbf6a'], refuse: ['Refusé', '#d4503c'], suspendu: ['Suspendu', '#a3a88c'] };
    return `<h1>Comptes des examinateurs</h1><div class="tw"><table><thead><tr><th>Compte</th><th>Rôle</th><th>Statut</th><th>Dernière connexion</th><th></th></tr></thead><tbody>${l.map((m) => `<tr><td><b>${esc(m.nom_rp)}</b><div class="mut">@${esc(m.username)}${m.discord ? ' · Discord' : ''}</div></td>
      <td>${m.role === 'responsable' ? 'Responsable' : 'Examinateur'}</td><td><span class="pill" style="--c:${ST[m.statut][1]}">${ST[m.statut][0]}</span></td><td class="mut">${m.derniere_connexion ? fmt(m.derniere_connexion) : '—'}</td>
      <td><div class="row">${m.statut !== 'actif' ? `<button class="btn sm" data-act="compte" data-id="${m.id}" data-s="actif">Valider</button>` : `<button class="btn sm ghost" data-act="compte" data-id="${m.id}" data-s="suspendu">Suspendre</button>`}
      ${m.statut === 'en_attente' ? `<button class="btn sm red" data-act="compte" data-id="${m.id}" data-s="refuse">Refuser</button>` : ''}
      ${m.statut === 'actif' ? `<button class="btn sm ghost" data-act="compte" data-id="${m.id}" data-r="${m.role === 'responsable' ? 'examinateur' : 'responsable'}">${m.role === 'responsable' ? 'Rétrograder' : 'Nommer responsable'}</button>` : ''}</div></td></tr>`).join('')}</tbody></table></div>`;
  },
  async journal() {
    const l = await api('activite');
    return `<h1>Journal</h1><div class="tw"><table><thead><tr><th>Date</th><th>Qui</th><th>Action</th></tr></thead><tbody>${l.map((x) => `<tr><td class="mut">${fmt(x.cree_le)}</td><td>${esc(x.nom)}</td><td>${esc(ACTIONS[x.action] || x.action)} <span class="mut">${esc(x.detail)}</span></td></tr>`).join('')}</tbody></table></div>`;
  },
  async profil() {
    return `<h1>Mon profil</h1><div class="card" style="max-width:480px">${moi.admin ? '<p class="mut">Tu es connecté avec le compte administrateur du hub : tu agis comme responsable.</p>' : `
      <label>Nom RP</label><input id="pn" value="${esc(moi.nom_rp)}"><label>Mon ID Discord (pour être prévenu quand un candidat rend sa copie)</label><input id="pd" inputmode="numeric" value="${esc(moi.discord_id || '')}" placeholder="Facultatif">
      <label>Nouveau mot de passe (laisse vide pour ne pas changer)</label><input id="pm" type="password" autocomplete="new-password"><button class="btn" data-act="saveProfil">Enregistrer</button>`}</div>`;
  },
};

function tableCopies(l) {
  if (!l.length) return '';
  return `<div class="tw"><table><thead><tr><th>Candidat</th><th>Examen</th><th>Statut</th><th>Note</th><th>Envoyé</th><th></th></tr></thead><tbody>${l.map((c) => `<tr><td><b>${esc(c.candidat_nom)}</b></td><td>${esc(c.titre)}</td><td>${pill(c)}</td>
    <td>${c.note_finale !== null ? `${Number(c.note_finale)}/${Number(c.note_max)}${c.mention ? ' · ' + esc(c.mention) : ''}` : '—'}</td><td class="mut">${fmt(c.envoye_le)}</td><td><a class="btn sm ghost" href="#/copie/${c.id}">${c.statut === 'soumis' ? 'Corriger' : 'Ouvrir'}</a></td></tr>`).join('')}</tbody></table></div>`;
}

/* ---------- Éditeur ---------- */
let ed = null, edId = null, dragIdx = null;
function majTotal() {
  const el = $('#total'); if (!el || !ed) return;
  const pts = ed.questions.reduce((s, q) => s + (Number(q.points) || 0), 0), man = ed.questions.filter((q) => q.type === 'texte' || q.type === 'paragraphe').length;
  el.textContent = `${ed.questions.length} question(s) · ${pts} pts${man ? ` · ${man} à corriger à la main` : ''}`;
}
function renderQs() {
  const box = $('#qs'); if (!box) return;
  if (!ed.questions.length) { box.innerHTML = '<p class="mut">Aucune question. Ajoute-en avec les boutons ci-dessous.</p>'; majTotal(); return; }
  box.innerHTML = ed.questions.map((q, i) => {
    const choix = q.type === 'unique' || q.type === 'multiple';
    return `<div class="card q" data-i="${i}"><div class="qh"><span class="handle" draggable="true" data-i="${i}" title="Glisser pour déplacer">⠿</span><b>${i + 1}.</b>
      <select data-i="${i}" data-f="type">${opts(TYPES, q.type)}</select><span class="sp"></span><label class="row" style="gap:6px">Points <input type="number" min="0" max="100" step="0.5" value="${Number(q.points) || 0}" data-i="${i}" data-f="points"></label>
      <button class="btn sm ghost" data-act="qup" data-i="${i}" aria-label="Monter">▲</button><button class="btn sm ghost" data-act="qdown" data-i="${i}" aria-label="Descendre">▼</button></div>
      <textarea maxlength="1000" placeholder="Énoncé de la question" data-i="${i}" data-f="enonce" style="min-height:60px">${esc(q.enonce)}</textarea>
      ${choix ? `<div class="mut" style="margin:4px 0 8px">${q.type === 'unique' ? 'Coche la bonne réponse' : 'Coche toutes les bonnes réponses'} (correction automatique)</div>
        ${q.options.map((o, j) => `<div class="opt"><input type="${q.type === 'unique' ? 'radio' : 'checkbox'}" name="b${i}" ${q.bonnes.includes(j) ? 'checked' : ''} data-i="${i}" data-j="${j}" data-f="bonne" aria-label="Bonne réponse">
          <input type="text" maxlength="300" placeholder="Option ${j + 1}" value="${esc(o)}" data-i="${i}" data-j="${j}" data-f="opt"><button class="btn sm ghost" data-act="delopt" data-i="${i}" data-j="${j}" ${q.options.length <= 2 ? 'disabled' : ''} aria-label="Retirer">×</button></div>`).join('')}
        <button class="btn sm ghost" data-act="addopt" data-i="${i}" ${q.options.length >= 12 ? 'disabled' : ''}>+ Option</button>` : `<div class="mut">Réponse ${q.type === 'texte' ? 'courte' : 'longue'} : tu la corriges à la main.</div>`}
      <div class="row" style="margin-top:12px"><label class="row" style="gap:8px"><input type="checkbox" ${q.obligatoire ? 'checked' : ''} data-i="${i}" data-f="oblig"> Réponse obligatoire</label><span class="sp"></span>
        <button class="btn sm ghost" data-act="dupq" data-i="${i}">Dupliquer</button><button class="btn sm red" data-act="delq" data-i="${i}">Supprimer</button></div></div>`;
  }).join('');
  majTotal();
}
const deplacer = (de, vers) => { if (de !== vers) { const [q] = ed.questions.splice(de, 1); ed.questions.splice(vers, 0, q); sale = true; } renderQs(); };
async function enregistrer() {
  ed.titre = $('#f-titre').value; ed.description = $('#f-desc').value;
  const d = $('#f-duree').value; ed.duree_min = d === '' ? null : Number(d); ed.seuil = Number($('#f-seuil').value); ed.melanger = $('#f-mel').checked; ed.actif = $('#f-actif').checked;
  const r = await api(edId ? 'examens/' + encodeURIComponent(edId) : 'examens', edId ? 'PUT' : 'POST', ed);
  sale = false; return r;
}

/* ---------- Correction ---------- */
let c = null, notes = {}, comm = {}, mention = '', commGen = '', mTouchee = false;
const attente = () => ['envoye', 'commence'].includes(c.statut);
const total = () => Object.values(notes).reduce((a, n) => a + (Number(n) || 0), 0);
const maxPts = () => c.questions.reduce((a, q) => a + Number(q.points), 0);
function reponse(q) {
  const r = c.reponses[q.id];
  if (r === undefined || r === null || r === '') return '';
  if (q.type === 'unique') return q.options[r] ?? '';
  if (q.type === 'multiple') return (Array.isArray(r) ? r : []).map((i) => q.options[i]).join(', ');
  return String(r);
}
function vueCopie() {
  return `<p class="mut"><a href="#/copies" style="color:var(--or)">← Copies</a></p><div class="row"><h1 style="margin:0">${esc(c.candidat_nom)}</h1>${pill(c)}</div><p class="mut">${esc(c.titre)}</p>
    <div class="card"><p class="mut">Envoyé le ${fmt(c.envoye_le)} par ${esc(c.envoye_par_nom || '—')} · ${c.commence_le ? 'commencé le ' + fmt(c.commence_le) : 'pas encore commencé'}${c.soumis_le ? ' · rendu le ' + fmt(c.soumis_le) : ''} · lien valable jusqu’au ${fmt(c.expire_le)}</p>
      <div class="row"><input id="lien" readonly value="${esc(c.lien)}" aria-label="Lien personnel" style="min-width:240px"><button class="btn sm ghost" data-act="copier">Copier le lien</button></div>
      <div class="row" style="margin-top:10px">${attente() && !c.expiree && c.candidat_discord_id ? '<button class="btn sm ghost" data-act="renvoyer">Renvoyer sur Discord</button>' : ''}${attente() ? '<button class="btn sm ghost" data-act="prolonger">Prolonger de 3 jours</button>' : ''}
      ${attente() && !c.expiree ? '<button class="btn sm ghost" data-act="revoquer">Révoquer le lien</button>' : ''}${!attente() ? `<a class="btn sm ghost" href="api/copies/${c.id}/pdf">Exporter en PDF</a>` : ''}<button class="btn sm red" data-act="suppCopie">Supprimer la copie</button></div></div>
    ${attente() ? `<p class="mut">${c.statut === 'envoye' ? 'Le candidat n’a pas encore commencé.' : 'Le candidat est en train de passer l’examen.'} Recharge la page pour voir l’avancement.</p>` : correction()}`;
}
function correction() {
  return `${c.questions.map((q, i) => { const rep = reponse(q), auto = q.type === 'unique' || q.type === 'multiple';
    return `<div class="card"><div class="row"><b>${i + 1}.</b><span class="pill" style="--c:${auto ? '#8fbf6a' : '#e0b84c'}">${auto ? 'Correction automatique' : 'À corriger à la main'}</span><span class="sp"></span><span class="mut">${Number(q.points)} pt(s)</span></div>
      <p>${esc(q.enonce)}</p><div class="ans ${rep ? '' : 'vide'}">${rep ? esc(rep) : 'Pas de réponse'}</div>${auto ? `<p class="mut">Attendu : ${esc((q.bonnes || []).map((k) => q.options[k]).join(', ') || 'non défini')}</p>` : ''}
      <div class="row" style="margin-top:10px"><label class="row" style="gap:6px">Points <input type="number" style="width:90px" min="0" max="${Number(q.points)}" step="0.5" data-q="${q.id}" data-k="note" value="${notes[q.id] ?? ''}"> / ${Number(q.points)}</label>
        <button class="btn sm ghost" data-act="max" data-q="${q.id}">Note maximale</button><input maxlength="1000" placeholder="Commentaire pour le candidat (facultatif)" data-q="${q.id}" data-k="comm" value="${esc(comm[q.id] || '')}" style="flex:2"></div></div>`; }).join('')}
    <div class="card"><h3>Résultat</h3><p style="font-size:22px;margin:0"><b id="tot"></b></p><p class="mut" id="seuil" style="margin:0 0 12px"></p>
      <label>Mention</label><select id="mention"><option value="">— Choisir —</option>${opts(['Admis', 'Ajourné', 'Sans mention'].map((m) => [m, m]), mention)}</select>
      <label>Commentaire général (visible par le candidat)</label><textarea id="cg" maxlength="2000">${esc(commGen)}</textarea>
      <div class="row" style="justify-content:flex-end">${c.resultat_rendu ? '<button class="btn ghost" data-act="retirer">Retirer le résultat</button><button class="btn" data-act="rendre">Mettre à jour le résultat</button>' : '<button class="btn ghost" data-act="brouillon">Enregistrer le brouillon</button><button class="btn" data-act="rendre">Rendre le résultat au candidat</button>'}</div></div>`;
}
function majTotalCopie() {
  const t = total(), m = maxPts(), p = m ? Math.round((t / m) * 100) : 0;
  $('#tot').textContent = `${t} / ${m} (${p} %)`; $('#seuil').textContent = `Seuil de réussite : ${c.seuil} % — ${p >= c.seuil ? 'atteint' : 'non atteint'}`;
  if (!mTouchee) { mention = p >= c.seuil ? 'Admis' : 'Ajourné'; $('#mention').value = mention; }
}
async function enregistrerCorrection(rendre) {
  const r = await api(`copies/${c.id}/corriger`, 'POST', { notes, commentaires: comm, mention, commentaire: commGen, rendre });
  if (!rendre) alert('Brouillon enregistré.'); else alert(r.dm ? 'Résultat rendu et envoyé au candidat sur Discord.' : 'Résultat rendu. Message Discord non envoyé : le candidat le verra via son lien.');
  route();
}

/* ---------- Envoi direct ---------- */
let envoiId = null, externes = [], recents = [];
async function ouvrirEnvoi(id) {
  const ex = (await api('examens')).find((e) => e.id === Number(id));
  if (!ex || !ex.actif) return alert('Cet examen est archivé.');
  envoiId = ex.id; externes = [];
  try { recents = await api('candidats-recents'); } catch (_) { recents = []; }
  modal(`<h3>Envoyer « ${esc(ex.titre)} »</h3>
    <label>Candidat (nom) et ID Discord facultatif</label>
    <div class="row"><input id="x-nom" list="recents" placeholder="Nom du candidat" maxlength="120" autocomplete="off"><input id="x-d" placeholder="ID Discord (15 à 25 chiffres)" inputmode="numeric" maxlength="25"><button class="btn sm" data-act="addcand">Ajouter</button></div>
    <datalist id="recents">${recents.map((r) => `<option value="${esc(r.nom)}"></option>`).join('')}</datalist><div id="chips" style="margin-top:8px"></div>
    <div class="row"><div style="flex:1"><label>Lien valable (jours)</label><input id="x-j" type="number" min="1" max="60" value="7"></div></div>
    <label>Message pour le candidat (facultatif)</label><textarea id="x-m" maxlength="500" style="min-height:60px"></textarea>
    <p class="mut">Chaque candidat reçoit un lien personnel, sans compte à créer. Si son ID Discord est renseigné, le bot le lui envoie en message privé ; sinon, tu pourras copier son lien.</p>
    <div class="row" style="justify-content:flex-end"><button class="btn ghost" data-act="close">Annuler</button><button class="btn" data-act="doenvoi">Envoyer</button></div>`);
  $('#x-nom').addEventListener('input', () => { const r = recents.find((x) => x.nom.toLowerCase() === $('#x-nom').value.trim().toLowerCase()); if (r && r.discord_id && !$('#x-d').value) $('#x-d').value = r.discord_id; });
  $('#x-nom').addEventListener('keydown', (e) => { if (e.key === 'Enter') ACT.addcand(); });
  chips();
}
const chips = () => { const b = $('#chips'); if (!b) return; b.innerHTML = externes.map((x, i) => `<span class="chip">${esc(x.nom)}${x.discord_id ? ' · Discord' : ''}<button data-act="rmcand" data-i="${i}" aria-label="Retirer">×</button></span>`).join(''); };

/* ---------- Actions ---------- */
const ACT = {
  close() { closeModal(); route(); },
  tab(b) { modeAuth = b.dataset.t; $('#fc').hidden = modeAuth !== 'c'; $('#fi').hidden = modeAuth !== 'i'; $('#tc').className = 'btn sm' + (modeAuth === 'c' ? '' : ' ghost'); $('#ti').className = 'btn sm' + (modeAuth === 'i' ? '' : ' ghost'); },
  async valider() {
    $('#er').textContent = '';
    try {
      if (modeAuth === 'c') { await api('connexion', 'POST', { username: $('#u').value, mot_de_passe: $('#p').value }); boot(); }
      else { await api('inscription', 'POST', { username: $('#iu').value, nom_rp: $('#in').value, mot_de_passe: $('#ip').value }); $('#er').style.color = 'var(--or)'; $('#er').textContent = 'Inscription envoyée : un responsable doit la valider.'; }
    } catch (e) { $('#er').style.color = ''; $('#er').textContent = e.message; }
  },
  envoyer: (b) => run(() => ouvrirEnvoi(b.dataset.id)),
  addcand() {
    const nom = $('#x-nom').value.trim(), d = $('#x-d').value.trim();
    if (!nom) return alert('Indique le nom du candidat.');
    if (d && !/^\d{15,25}$/.test(d)) return alert('Un ID Discord, ce sont 15 à 25 chiffres.');
    externes.push({ nom, discord_id: d }); $('#x-nom').value = ''; $('#x-d').value = ''; chips();
  },
  rmcand(b) { externes.splice(Number(b.dataset.i), 1); chips(); },
  doenvoi: (b) => run(async () => {
    if ($('#x-nom').value.trim()) ACT.addcand();
    if (!externes.length) return alert('Ajoute au moins un candidat.');
    b.disabled = true;
    try {
      const { copies } = await api(`examens/${envoiId}/envoyer`, 'POST', { candidats: externes, expire_jours: Number($('#x-j').value) || 7, message: $('#x-m').value.trim() });
      window.__liens = copies;
      modal(`<h3>Envoi terminé</h3>${copies.map((x, i) => x.ok ? `<div class="card" style="margin-bottom:10px"><div class="row"><b>${esc(x.nom)}</b><span class="sp"></span><span class="pill" style="--c:${x.dm ? '#8fbf6a' : '#e0b84c'}">${x.dm ? 'Envoyé sur Discord' : 'À transmettre'}</span></div>
        ${x.dm ? '' : `<p class="mut">Message Discord non envoyé (${esc(motif(x.raison))}). Copie le lien et transmets-le au candidat.</p>`}<button class="btn sm ghost" data-act="copierlien" data-i="${i}">Copier le lien</button></div>` : `<div class="card" style="margin-bottom:10px"><b>${esc(x.nom)}</b> <span class="pill" style="--c:#d4503c">Non envoyé</span><p class="mut">${esc(x.raison)}</p></div>`).join('')}
        <div class="row" style="justify-content:flex-end"><a class="btn ghost" href="#/copies?f=attente" data-act="close">Voir les copies</a><button class="btn" data-act="close">Fermer</button></div>`);
    } finally { b.disabled = false; }
  }),
  async copierlien(b) { try { await navigator.clipboard.writeText(window.__liens[Number(b.dataset.i)].lien); b.textContent = 'Lien copié ✓'; } catch (_) { alert('Copie impossible : sélectionne le lien à la main.'); } },
  dupliquer: (b) => run(async () => { await api(`examens/${b.dataset.id}/dupliquer`, 'POST'); route(); }),
  suppExamen: (b) => run(async () => { if (confirm('Supprimer cet examen ? Les copies déjà envoyées sont conservées.')) { await api(`examens/${b.dataset.id}`, 'DELETE'); route(); } }),
  addq(b) { const t = b.dataset.t, q = { type: t, enonce: '', points: 1, obligatoire: false, options: t === 'unique' || t === 'multiple' ? ['', ''] : [], bonnes: [] }; ed.questions.push(q); sale = true; renderQs(); const k = document.querySelectorAll('.q'); const d = k[k.length - 1]; if (d) { d.scrollIntoView({ behavior: 'smooth', block: 'center' }); d.querySelector('textarea').focus(); } },
  qup(b) { const i = Number(b.dataset.i); if (i > 0) deplacer(i, i - 1); },
  qdown(b) { const i = Number(b.dataset.i); if (i < ed.questions.length - 1) deplacer(i, i + 1); },
  dupq(b) { const i = Number(b.dataset.i), k = JSON.parse(JSON.stringify(ed.questions[i])); delete k.id; ed.questions.splice(i + 1, 0, k); sale = true; renderQs(); },
  delq(b) { const i = Number(b.dataset.i); if (!ed.questions[i].enonce.trim() || confirm('Supprimer cette question ?')) { ed.questions.splice(i, 1); sale = true; renderQs(); } },
  addopt(b) { const q = ed.questions[Number(b.dataset.i)]; if (q.options.length < 12) { q.options.push(''); renderQs(); } },
  delopt(b) { const q = ed.questions[Number(b.dataset.i)], j = Number(b.dataset.j); if (q.options.length > 2) { q.options.splice(j, 1); q.bonnes = q.bonnes.filter((x) => x !== j).map((x) => (x > j ? x - 1 : x)); renderQs(); } },
  saveEx: () => run(async () => { await enregistrer(); location.hash = '#/examens'; }),
  saveSend: () => run(async () => { const r = await enregistrer(); location.hash = '#/examens'; setTimeout(() => run(() => ouvrirEnvoi(r.id)), 300); }),
  copier() { const el = $('#lien'); navigator.clipboard.writeText(el.value).then(() => alert('Lien copié.'), () => { el.select(); alert('Sélectionné : copie-le avec Ctrl+C.'); }); },
  renvoyer: () => run(async () => { const r = await api(`copies/${c.id}/renvoyer`, 'POST'); alert(r.dm ? 'Lien renvoyé sur Discord.' : 'Message Discord non envoyé.'); }),
  prolonger: () => run(async () => { await api(`copies/${c.id}/expiration`, 'PATCH', { jours: 3 }); route(); }),
  revoquer: () => run(async () => { if (confirm('Révoquer ce lien ? Le candidat ne pourra plus y accéder.')) { await api(`copies/${c.id}/expiration`, 'PATCH', { jours: 0 }); route(); } }),
  suppCopie: () => run(async () => { if (confirm('Supprimer définitivement cette copie ?')) { await api(`copies/${c.id}`, 'DELETE'); location.hash = '#/copies'; } }),
  max(b) { const q = c.questions.find((x) => x.id === b.dataset.q); notes[q.id] = Number(q.points); document.querySelector(`[data-k="note"][data-q="${q.id}"]`).value = q.points; majTotalCopie(); },
  brouillon: () => run(() => enregistrerCorrection(false)),
  rendre: () => run(() => enregistrerCorrection(true)),
  retirer: () => run(async () => { if (confirm('Retirer le résultat ? Le candidat ne le verra plus.')) { await api(`copies/${c.id}/retirer-resultat`, 'POST'); route(); } }),
  compte: (b) => run(async () => { await api('comptes/' + b.dataset.id, 'PUT', { statut: b.dataset.s, role: b.dataset.r }); await refreshMoi(); route(); }),
  saveProfil: () => run(async () => { await api('moi', 'PUT', { nom_rp: $('#pn').value, discord_id: $('#pd').value, mot_de_passe: $('#pm').value }); await refreshMoi(); alert('Profil enregistré.'); }),
  async logout() { await api('deconnexion', 'POST'); moi = null; boot(); },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (b && ACT[b.dataset.act]) { if (b.tagName !== 'A') e.preventDefault(); ACT[b.dataset.act](b); }
  if (e.target.id === 'modal') closeModal();
});
document.addEventListener('input', (e) => {
  const t = e.target, f = t.dataset.f, i = Number(t.dataset.i);
  if (f && ed && !Number.isNaN(i)) {
    const q = ed.questions[i]; if (!q) return;
    if (f === 'enonce') q.enonce = t.value; else if (f === 'points') q.points = t.value === '' ? 0 : parseFloat(t.value); else if (f === 'opt') q.options[Number(t.dataset.j)] = t.value;
    sale = true; majTotal(); return;
  }
  if (t.dataset.k === 'note') { if (t.value === '') delete notes[t.dataset.q]; else notes[t.dataset.q] = parseFloat(t.value); majTotalCopie(); }
  else if (t.dataset.k === 'comm') comm[t.dataset.q] = t.value;
  else if (t.id === 'cg') commGen = t.value;
});
document.addEventListener('change', (e) => {
  const t = e.target, f = t.dataset.f, i = Number(t.dataset.i);
  if (f && ed && !Number.isNaN(i)) {
    const q = ed.questions[i]; if (!q) return;
    if (f === 'type') { q.type = t.value; if ((q.type === 'unique' || q.type === 'multiple') && (!q.options || q.options.length < 2)) q.options = ['', '']; if (q.type === 'unique') q.bonnes = q.bonnes.slice(0, 1); renderQs(); }
    else if (f === 'oblig') q.obligatoire = t.checked;
    else if (f === 'bonne') { const j = Number(t.dataset.j); q.bonnes = q.type === 'unique' ? [j] : t.checked ? [...new Set([...q.bonnes, j])] : q.bonnes.filter((x) => x !== j); }
    sale = true;
  } else if (t.id === 'mention') { mention = t.value; mTouchee = true; }
});
// Glisser-déposer des questions (poignée) ; les boutons ▲ ▼ servent sur mobile
document.addEventListener('dragstart', (e) => { const h = e.target.closest && e.target.closest('.handle'); if (!h) return; dragIdx = Number(h.dataset.i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragIdx)); e.dataTransfer.setDragImage(h.closest('.q'), 20, 20); });
document.addEventListener('dragover', (e) => { const q = e.target.closest && e.target.closest('.q'); if (!q || dragIdx === null) return; e.preventDefault(); document.querySelectorAll('.q.over').forEach((x) => x.classList.remove('over')); q.classList.add('over'); });
document.addEventListener('drop', (e) => { const q = e.target.closest && e.target.closest('.q'); if (!q || dragIdx === null) return; e.preventDefault(); const de = dragIdx; dragIdx = null; deplacer(de, Number(q.dataset.i)); });
document.addEventListener('dragend', () => { dragIdx = null; document.querySelectorAll('.q.over').forEach((x) => x.classList.remove('over')); });
window.addEventListener('beforeunload', (e) => { if (sale) { e.preventDefault(); e.returnValue = ''; } });

/* ---------- Routeur ---------- */
async function refreshMoi() { const d = await api('moi'); moi = d.compte; enAttente = d.en_attente; header(); }
function header() {
  const h = (location.hash || '#/').split('?')[0], on = (p) => (h === p || h.startsWith(p + '/') ? 'on' : '');
  $('#top').innerHTML = `<span class="logo">📜 Examens de Suna</span><a href="#/" class="${h === '#/' || h === '#' ? 'on' : ''}">Accueil</a><a href="#/examens" class="${on('#/examens') || on('#/editeur')}">Examens</a><a href="#/copies" class="${on('#/copies') || on('#/copie')}">Copies</a>
    ${resp() ? `<a href="#/comptes" class="${on('#/comptes')}">Comptes${enAttente ? `<span class="dot">${enAttente}</span>` : ''}</a><a href="#/journal" class="${on('#/journal')}">Journal</a>` : ''}<a href="#/profil" class="${on('#/profil')}">Profil</a><span class="sp"></span><span class="mut">${esc(moi.nom_rp)}</span><a href="#" data-act="logout">Déconnexion</a>`;
}
async function route() {
  if (!moi) return;
  if (sale && !confirm('Quitter sans enregistrer les modifications ?')) { return; }
  sale = false;
  const [path, qs] = (location.hash || '#/').slice(1).split('?');
  const a = path.split('/').filter(Boolean), nom = a[0] || 'accueil';
  const v = VUES[nom] && (nom !== 'comptes' && nom !== 'journal' || resp()) ? nom : 'accueil';
  header(); closeModal(); apres = null;
  try { $('#app').innerHTML = await VUES[v](a, new URLSearchParams(qs || '')); if (apres) apres(); } catch (e) { $('#app').innerHTML = `<div class="card"><p class="err">${esc(e.message)}</p></div>`; }
}
window.addEventListener('hashchange', route);
async function boot() {
  const d = await fetch('api/moi').then((r) => r.json()).catch(() => ({}));
  moi = d.compte || null; enAttente = d.en_attente || 0;
  if (!moi) return authView();
  route();
}
boot();
