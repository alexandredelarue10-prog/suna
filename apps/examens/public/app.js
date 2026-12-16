const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (d) => new Date(d).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
const TYPES = [['unique', 'Choix unique'], ['multiple', 'Cases à cocher'], ['texte', 'Réponse courte'], ['paragraphe', 'Paragraphe']];
const ACTIONS = { examen_cree: 'Examen créé', examen_modifie: 'Examen modifié', examen_supprime: 'Examen supprimé', examen_ouvert: 'Examen ouvert aux candidats', examen_ferme: 'Examen fermé', lien_renouvele: 'Lien public renouvelé', copies_supprimees: 'Copies supprimées', copie_corrigee: 'Correction enregistrée', resultat_rendu: 'Résultat rendu', resultat_retire: 'Résultat retiré', copie_supprimee: 'Copie supprimée', compte_modifie: 'Compte modifié', compte_supprime: 'Compte supprimé', cours_cree: 'Cours ajouté', cours_modifie: 'Cours modifié', cours_publie: 'Cours publié', cours_masque: 'Cours repassé en interne', cours_supprime: 'Cours supprimé' };
let moi = null, enAttente = 0, apres = null, sale = false;

async function api(url, method, body) {
  const r = await fetch('api/' + url, { method: method || 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status === 401 && moi) { moi = null; boot(); } throw new Error(d.error || 'Erreur'); }
  return d;
}
let toastT = null;
function toast(msg, err) {
  let e = $('#toast');
  if (!e) { e = document.createElement('div'); e.id = 'toast'; e.setAttribute('role', 'status'); document.body.appendChild(e); }
  e.textContent = msg; e.className = err ? 'err' : ''; e.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { e.hidden = true; }, 3800);
}
const run = async (fn) => { try { await fn(); } catch (e) { toast(e.message, true); } };
const opts = (list, sel) => list.map(([v, l]) => `<option value="${v}" ${String(v) === String(sel) ? 'selected' : ''}>${esc(l)}</option>`).join('');
const can = (p) => !!(moi && moi.perms && moi.perms[p]);
const copier = (t) => navigator.clipboard.writeText(t).then(() => toast('Lien copié.'), () => toast('Copie impossible : sélectionne le lien à la main.', true));
function statutInfo(c) {
  if (c.statut === 'corrige') return c.resultat_rendu ? ['Rendu', '#8fbf6a'] : ['Corrigé', '#a3a88c'];
  if (c.statut === 'soumis') return ['À corriger', '#e0b84c'];
  return c.expiree ? ['Expiré', '#d4503c'] : ['En cours', '#6fa8dc'];
}
const pill = (c) => { const [l, col] = statutInfo(c); return `<span class="pill" style="--c:${col}">${l}</span>`; };
const toLocal = (d) => { if (!d) return ''; const x = new Date(d); return new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };

/* ---------- Connexion ---------- */
let modeAuth = 'c';
function authView() {
  $('#top').innerHTML = '';
  $('#app').innerHTML = `<div class="card auth center"><div class="emb"></div><h1>Examens de Suna</h1><p class="mut">Espace des examinateurs</p>
    <div class="tabs"><button class="btn sm" data-act="tab" data-t="c" id="tc">Connexion</button><button class="btn sm ghost" data-act="tab" data-t="i" id="ti">Inscription</button></div>
    <form id="fc" style="text-align:left"><label for="u">Identifiant</label><input id="u" autocomplete="username"><label for="p">Mot de passe</label><input id="p" type="password" autocomplete="current-password"></form>
    <form id="fi" style="text-align:left" hidden><label for="iu">Identifiant</label><input id="iu" autocomplete="username"><label for="in">Nom RP</label><input id="in"><label for="ip">Mot de passe (8 caractères min.)</label><input id="ip" type="password" autocomplete="new-password"></form>
    <div class="err" id="er" role="alert"></div><button class="btn" data-act="valider" style="width:100%">Valider</button>
    <p class="mut" style="margin-top:12px">Un co-gérant, gérant ou dirigeant de l’Instruction doit valider ton inscription et t’attribuer ton grade.</p></div>`;
}

/* ---------- Vues ---------- */
const VUES = {
  async accueil() {
    if (!can('examens')) {
      const [st, l] = await Promise.all([api('stats'), api('cours')]);
      return `<h1>Bonjour, ${esc(moi.nom_rp)}</h1><p class="mut">${esc(moi.grade)}</p>
        <div class="stats"><div class="card"><div class="stat">${st.cours}</div><div class="mut">Cours enregistrés</div></div><div class="card"><div class="stat">${l.filter((c) => c.modifiable).length}</div><div class="mut">Mes cours</div></div></div>
        <div class="row" style="margin-bottom:14px"><a class="btn" href="#/cours/new">+ Nouveau cours</a><a class="btn ghost" href="#/cours">Tous les cours</a></div>
        <h2>Derniers cours</h2>${l.slice(0, 8).map((c) => `<a class="card cours-card" href="#/cours/${c.id}"><h3>${esc(c.titre)}</h3><p class="mut" style="margin:0">${c.categorie ? esc(c.categorie) + ' · ' : ''}${c.date_cours ? dateCourte(c.date_cours) + ' · ' : ''}${esc(c.instructeur_nom || '')}</p></a>`).join('') || '<p class="mut">Aucun cours pour le moment.</p>'}`;
    }
    const [st, cp] = await Promise.all([api('stats'), api('copies?statut=soumis')]);
    return `<h1>Bonjour, ${esc(moi.nom_rp)}</h1><p class="mut">${esc(moi.grade)}</p>
      <div class="stats"><div class="card"><div class="stat">${st.a_corriger}</div><div class="mut">À corriger</div></div><div class="card"><div class="stat">${st.en_cours}</div><div class="mut">En cours de passage</div></div>
      <div class="card"><div class="stat">${st.corrigees}</div><div class="mut">Corrigées</div></div><div class="card"><div class="stat">${st.ouverts}</div><div class="mut">Examens ouverts</div></div><div class="card"><div class="stat">${st.cours}</div><div class="mut">Cours</div></div></div>
      <div class="row" style="margin-bottom:14px"><a class="btn" href="#/editeur">+ Nouvel examen</a><a class="btn ghost" href="#/examens">Examens</a><a class="btn ghost" href="#/cours/new">+ Nouveau cours</a></div>
      <h2>Copies à corriger</h2>${tableCopies(cp, true) || '<p class="mut">Rien à corriger pour le moment.</p>'}`;
  },
  async examens() {
    const ex = await api('examens');
    return `<div class="row" style="margin-bottom:14px"><h1 style="margin:0">Examens</h1><span class="sp"></span><a class="btn" href="#/editeur">+ Nouvel examen</a></div>
      <div class="grid">${ex.map((e) => `<div class="card"><div class="row" style="margin-bottom:6px"><span class="pill" style="--c:${e.ouverte ? '#8fbf6a' : '#a3a88c'}">${e.ouverte ? 'Ouvert' : e.ouvert ? 'Date limite dépassée' : 'Fermé'}</span>
        ${e.a_corriger ? `<span class="pill" style="--c:#e0b84c">${e.a_corriger} à corriger</span>` : ''}${e.en_cours ? `<span class="pill" style="--c:#6fa8dc">${e.en_cours} en cours</span>` : ''}</div>
        <h3>${esc(e.titre)}</h3><p class="mut">${esc((e.description || '').slice(0, 110))}</p>
        <p class="mut">${e.nb_questions} question(s) · ${e.total_points} pts · ${e.duree_min ? e.duree_min + ' min' : 'sans limite'} · seuil ${e.seuil} % · ${e.nb_copies} copie(s)${e.date_limite ? '<br>Date limite : ' + fmt(e.date_limite) : ''}<br>Par ${esc(e.cree_par_nom || '—')}</p>
        <label>Lien à diffuser à tous les candidats</label><input readonly value="${esc(e.lien)}" aria-label="Lien public" onfocus="this.select()" style="margin-bottom:6px"><div class="row" style="margin-bottom:12px"><button class="btn sm" data-act="copierlien" data-l="${esc(e.lien)}">Copier le lien</button><button class="btn sm ghost" data-act="partager" data-l="${esc(e.lien)}" data-t="${esc(e.titre)}">Partager</button></div>
        <div class="row"><button class="btn sm ${e.ouvert ? 'ghost' : ''}" data-act="ouvrir" data-id="${e.id}" data-o="${e.ouvert ? 0 : 1}">${e.ouvert ? 'Fermer l’accès' : 'Ouvrir l’accès'}</button><a class="btn sm ghost" href="#/editeur/${e.id}">Modifier</a>
        <a class="btn sm ghost" href="#/copies?examen=${e.id}">Copies</a><a class="btn sm ghost" href="#/stats/${e.id}">Statistiques</a><button class="btn sm ghost" data-act="dupliquer" data-id="${e.id}">Dupliquer</button>${e.modifiable ? `<button class="btn sm red" data-act="suppExamen" data-id="${e.id}">Supprimer</button>` : ''}</div></div>`).join('') || '<p class="mut">Aucun examen. Crée le premier avec « + Nouvel examen ».</p>'}</div>`;
  },
  async copies(a, q) {
    const f = q.get('f') || '', examen = q.get('examen') || '';
    const [l, ex] = await Promise.all([api('copies' + (examen ? '?examen_id=' + encodeURIComponent(examen) : '')), api('examens')]);
    listeCopies = l;
    const FL = { '': 'Toutes', soumis: 'À corriger', commence: 'En cours', corrige: 'Corrigées' };
    const base = '#/copies?' + (examen ? 'examen=' + encodeURIComponent(examen) + '&' : '');
    apres = () => { filtrerCopies(); };
    cf = f;
    return `<h1>Copies</h1><div class="row" style="margin-bottom:10px">${Object.entries(FL).map(([k, v]) => `<a class="btn sm ${k === f ? '' : 'ghost'}" href="${base}f=${k}">${v}</a>`).join('')}</div>
      <div class="row" style="margin-bottom:14px"><input id="rech" type="search" placeholder="Rechercher un candidat ou un code…" aria-label="Rechercher" style="flex:2"><select id="selex" aria-label="Examen"><option value="">Tous les examens</option>${opts(ex.map((e) => [e.id, e.titre]), examen)}</select>
      <select id="tri" aria-label="Tri">${opts([['date', 'Plus récentes'], ['nom', 'Nom A → Z'], ['note', 'Meilleures notes']], 'date')}</select>
      ${examen ? `<a class="btn sm ghost" href="api/examens/${encodeURIComponent(examen)}/export.csv">Exporter en CSV</a>` : ''}</div><div id="liste"></div>`;
  },
  async editeur(a) {
    const id = a[1];
    ed = { titre: '', description: '', duree_min: null, seuil: 50, melanger: false, ouvert: false, date_limite: null, une_tentative: true, info_label: '', resultat_auto: false, montrer_corrections: false, questions: [] };
    edId = null;
    if (id) { ed = await api('examens/' + encodeURIComponent(id)); edId = id; }
    ed.cours_ids = ed.cours_ids || [];
    const lc = await api('cours').catch(() => []);
    sale = false; apres = () => { renderQs(); };
    return `<div class="row" style="margin-bottom:6px"><h1 style="margin:0">${id ? 'Modifier l’examen' : 'Nouvel examen'}</h1></div><p class="mut"><a href="#/examens" style="color:var(--or)">← Retour aux examens</a></p>
      <div class="card"><label for="f-titre">Titre *</label><input id="f-titre" maxlength="150" value="${esc(ed.titre)}"><label for="f-desc">Consignes pour les candidats</label><textarea id="f-desc" maxlength="2000">${esc(ed.description)}</textarea>
        <div class="row"><div style="flex:1"><label for="f-duree">Durée (minutes)</label><input id="f-duree" type="number" min="1" max="600" placeholder="Sans limite" value="${ed.duree_min ?? ''}"></div><div style="flex:1"><label for="f-seuil">Seuil de réussite (%)</label><input id="f-seuil" type="number" min="0" max="100" value="${ed.seuil}"></div></div></div>
      <div class="card"><h3>Accès par le lien public</h3>
        <label class="chk"><input type="checkbox" id="f-ouvert" ${ed.ouvert ? 'checked' : ''}> Accès ouvert : tout le monde avec le lien peut passer l’examen</label>
        <div class="row"><div style="flex:1"><label for="f-date">Date limite (facultatif)</label><input id="f-date" type="datetime-local" value="${toLocal(ed.date_limite)}"></div><div style="flex:1"><label for="f-info">Information demandée en plus du nom (facultatif)</label><input id="f-info" maxlength="40" placeholder="Ex. : Matricule, Grade, Pseudo Discord" value="${esc(ed.info_label)}"></div></div>
        <label class="chk"><input type="checkbox" id="f-une" ${ed.une_tentative ? 'checked' : ''}> Une seule copie par nom (empêche de repasser l’examen sous le même nom)</label></div>
      <div class="card"><h3>Questions et résultats</h3>
        <label class="chk"><input type="checkbox" id="f-mel" ${ed.melanger ? 'checked' : ''}> Mélanger les questions et les options pour chaque candidat</label>
        <label class="chk"><input type="checkbox" id="f-auto" ${ed.resultat_auto ? 'checked' : ''}> Résultat immédiat : le candidat voit sa note dès qu’il rend sa copie <span class="mut">(uniquement si toutes les questions sont à choix)</span></label>
        <label class="chk"><input type="checkbox" id="f-corr" ${ed.montrer_corrections ? 'checked' : ''}> Montrer les bonnes réponses et les explications dans le résultat</label></div>
      ${lc.length ? `<div class="card"><h3>Cours à réviser</h3><p class="mut">Les cours publiés cochés ici sont proposés aux candidats sur la page de l’examen.</p>${lc.map((k) => `<label class="chk"><input type="checkbox" data-cours="${k.id}" ${ed.cours_ids.includes(k.id) ? 'checked' : ''}> ${esc(k.titre)} <span class="mut">${k.categorie ? '· ' + esc(k.categorie) : ''}${k.publie ? '' : ' · non publié (invisible pour les candidats)'}</span></label>`).join('')}</div>` : ''}
      <div class="row" style="margin:6px 0"><h2 style="margin:0">Questions</h2><span class="sp"></span><span class="mut" id="total"></span></div><div id="qs"></div>
      <div class="row" style="margin:10px 0 24px">${TYPES.map(([t, l]) => `<button class="btn sm ghost" data-act="addq" data-t="${t}">+ ${l}</button>`).join('')}</div>
      <div class="row" style="justify-content:flex-end"><a class="btn ghost" href="#/examens">Annuler</a><button class="btn" data-act="saveEx">Enregistrer</button></div>`;
  },
  async copie(a) {
    c = await api('copies/' + encodeURIComponent(a[1]));
    notes = { ...c.notes }; comm = { ...c.commentaires }; mention = c.mention || ''; commGen = c.commentaire || ''; mTouchee = !!c.mention;
    apres = () => { if (c.statut !== 'commence') majTotalCopie(); };
    return vueCopie();
  },
  async cours(a) {
    if (a[1] === 'new') return coursForm(null);
    if (a[1] && a[2] === 'edit') return coursForm(await api('cours/' + encodeURIComponent(a[1])));
    if (a[1]) return coursVue(await api('cours/' + encodeURIComponent(a[1])));
    listeCours = await api('cours'); apres = () => { filtrerCours(); };
    const cats = [...new Set(listeCours.map((c) => c.categorie).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'fr'));
    return `<div class="row" style="margin-bottom:14px"><h1 style="margin:0">Cours</h1><span class="sp"></span><a class="btn" href="#/cours/new">+ Nouveau cours</a></div>
      <p class="mut">Les instructeurs consignent ici les cours qu’ils ont déjà donnés. Un cours reste interne tant qu’il n’est pas publié ; publié, il apparaît dans la bibliothèque des candidats.</p>
      <div class="row" style="margin-bottom:14px"><input id="rechc" type="search" placeholder="Rechercher un cours ou un instructeur…" aria-label="Rechercher" style="flex:2"><select id="selcat" aria-label="Catégorie"><option value="">Toutes les catégories</option>${opts(cats.map((c) => [c, c]), '')}</select>
      <label class="chk" style="margin:0"><input type="checkbox" id="nonpub"> Internes seulement</label><a class="btn sm ghost" href="cours.html" target="_blank" rel="noopener">Bibliothèque publique ↗</a></div><div id="listec"></div>`;
  },
  async stats(a) {
    const s = await api(`examens/${encodeURIComponent(a[1])}/stats`);
    const max = Math.max(1, ...s.histo);
    return `<p class="mut"><a href="#/examens" style="color:var(--or)">← Examens</a></p><h1>${esc(s.titre)}</h1>
      <div class="stats"><div class="card"><div class="stat">${s.total}</div><div class="mut">Copies</div></div><div class="card"><div class="stat">${s.rendues}</div><div class="mut">Rendues</div></div>
      <div class="card"><div class="stat">${s.moyenne === null ? '—' : s.moyenne + ' %'}</div><div class="mut">Moyenne</div></div><div class="card"><div class="stat">${s.reussite === null ? '—' : s.reussite + ' %'}</div><div class="mut">Réussite (seuil ${s.seuil} %)</div></div></div>
      <div class="row" style="margin-bottom:14px"><a class="btn ghost" href="#/copies?examen=${encodeURIComponent(a[1])}">Voir les copies</a><a class="btn ghost" href="api/examens/${encodeURIComponent(a[1])}/export.csv">Exporter en CSV</a><button class="btn red" data-act="viderCopies" data-id="${esc(a[1])}">Supprimer toutes les copies</button></div>
      <div class="card"><h3>Répartition des notes <span class="mut">(copies corrigées : ${s.corrigees})</span></h3><div class="histo">${s.histo.map((n, i) => `<div class="col" title="${i * 10}–${i * 10 + 10} % : ${n} copie(s)"><span class="n">${n || ''}</span><i style="height:${Math.round((n / max) * 100)}%"></i><span class="l">${i * 10}</span></div>`).join('')}</div></div>
      <div class="card"><h3>Réussite par question</h3>${s.questions.map((q, i) => `<div style="margin:10px 0"><div class="row"><span style="flex:1">${i + 1}. ${esc(q.enonce.slice(0, 90))}</span><b>${q.taux === null ? '—' : q.taux + ' %'}</b></div>
        <div class="track" style="margin:6px 0"><i style="width:${q.taux || 0}%;background:${q.taux !== null && q.taux < 40 ? '#d4503c' : 'var(--or)'}"></i></div></div>`).join('') || '<p class="mut">Pas encore de données.</p>'}</div>`;
  },
  async comptes() {
    const l = await api('comptes');
    const ST = { en_attente: ['En attente', '#e0b84c'], actif: ['Actif', '#8fbf6a'], refuse: ['Refusé', '#d4503c'], suspendu: ['Suspendu', '#a3a88c'] };
    const sel = (m, v) => `<select class="gradesel" data-id="${m.id}" aria-label="Grade de ${esc(m.nom_rp)}">${opts(moi.assignables.map((g) => [g.cle, g.nom]), v)}</select>`;
    return `<h1>Comptes</h1><p class="mut">Tu peux gérer les comptes de grade inférieur au tien et attribuer les grades inférieurs au tien.</p>
      <div class="tw"><table><thead><tr><th>Compte</th><th>Grade</th><th>Statut</th><th>Dernière connexion</th><th></th></tr></thead><tbody>${l.map((m) => `<tr><td><b>${esc(m.nom_rp)}</b><div class="mut">@${esc(m.username)}</div></td>
      <td>${m.modifiable && m.statut !== 'refuse' ? sel(m, m.role) : esc(m.grade)}</td><td><span class="pill" style="--c:${ST[m.statut][1]}">${ST[m.statut][0]}</span></td><td class="mut">${m.derniere_connexion ? fmt(m.derniere_connexion) : '—'}</td>
      <td>${m.modifiable ? `<div class="row">${m.statut !== 'actif' ? `<button class="btn sm" data-act="compte" data-id="${m.id}" data-s="actif">${m.statut === 'en_attente' ? 'Valider avec ce grade' : 'Réactiver'}</button>` : `<button class="btn sm ghost" data-act="compte" data-id="${m.id}" data-s="suspendu">Suspendre</button>`}
      ${m.statut === 'en_attente' ? `<button class="btn sm red" data-act="compte" data-id="${m.id}" data-s="refuse">Refuser</button>` : ''}<button class="btn sm red" data-act="suppCompte" data-id="${m.id}" data-n="${esc(m.nom_rp)}">Supprimer</button></div>` : '<span class="mut">—</span>'}</td></tr>`).join('')}</tbody></table></div>`;
  },
  async journal() {
    const l = await api('activite');
    return `<h1>Journal</h1><div class="tw"><table><thead><tr><th>Date</th><th>Qui</th><th>Action</th></tr></thead><tbody>${l.map((x) => `<tr><td class="mut">${fmt(x.cree_le)}</td><td>${esc(x.nom)}</td><td>${esc(ACTIONS[x.action] || x.action)} <span class="mut">${esc(x.detail)}</span></td></tr>`).join('')}</tbody></table></div>`;
  },
  async profil() {
    return `<h1>Mon profil</h1><div class="card" style="max-width:480px"><p><span class="pill">${esc(moi.grade)}</span></p>${moi.admin ? '<p class="mut">Tu es connecté avec le compte administrateur du hub : tu agis comme responsable.</p>' : `
      <label for="pn">Nom RP</label><input id="pn" value="${esc(moi.nom_rp)}"><label for="pm">Nouveau mot de passe (laisse vide pour ne pas changer)</label><input id="pm" type="password" autocomplete="new-password"><button class="btn" data-act="saveProfil">Enregistrer</button>`}</div>`;
  },
};


/* ---------- Cours ---------- */
let listeCours = [];
function filtrerCours() {
  const q = ($('#rechc').value || '').trim().toLowerCase(), cat = $('#selcat').value, interne = $('#nonpub').checked;
  const l = listeCours.filter((c) => (!cat || c.categorie === cat) && (!interne || !c.publie) && (!q || `${c.titre} ${c.instructeur_nom} ${c.categorie}`.toLowerCase().includes(q)));
  $('#listec').innerHTML = l.length ? `<p class="mut">${l.length} cours</p><div class="tw"><table><thead><tr><th>Cours</th><th>Catégorie</th><th>Donné le</th><th>Instructeur</th><th>Statut</th><th></th></tr></thead><tbody>${l.map((c) => `<tr><td><b>${esc(c.titre)}</b></td><td>${esc(c.categorie || '—')}</td>
    <td class="mut">${c.date_cours ? dateCourte(c.date_cours) : '—'}</td><td>${esc(c.instructeur_nom || '—')}${c.nb_participants ? `<div class="mut">${c.nb_participants} participant(s)</div>` : ''}</td>
    <td><span class="pill" style="--c:${c.publie ? '#8fbf6a' : '#a3a88c'}">${c.publie ? 'Publié' : 'Interne'}</span></td><td><a class="btn sm ghost" href="#/cours/${c.id}">Ouvrir</a></td></tr>`).join('')}</tbody></table></div>` : '<p class="mut">Aucun cours. Ajoute le premier avec « + Nouveau cours ».</p>';
}
const dateCourte = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { dateStyle: 'long' });
function coursVue(k) {
  return `<p class="mut"><a href="#/cours" style="color:var(--or)">← Cours</a></p><div class="row"><h1 style="margin:0">${esc(k.titre)}</h1><span class="pill" style="--c:${k.publie ? '#8fbf6a' : '#a3a88c'}">${k.publie ? 'Publié' : 'Interne'}</span></div>
    <p class="mut">${k.categorie ? esc(k.categorie) + ' · ' : ''}${k.date_cours ? 'donné le ' + dateCourte(k.date_cours) + ' · ' : ''}par ${esc(k.instructeur_nom || '—')}</p>
    <div class="row" style="margin-bottom:14px">${k.modifiable ? `<a class="btn sm" href="#/cours/${k.id}/edit">Modifier</a>${can('cours_publier') ? `<button class="btn sm ghost" data-act="publierCours" data-id="${k.id}" data-p="${k.publie ? 0 : 1}">${k.publie ? 'Repasser en interne' : 'Publier pour les candidats'}</button>` : ''}<button class="btn sm red" data-act="suppCours" data-id="${k.id}">Supprimer</button>` : ''}
      ${k.lien_public ? `<button class="btn sm ghost" data-act="copierlien" data-l="${esc(k.lien_public)}">Copier le lien public</button>` : ''}</div>
    <div class="card md">${md(k.contenu) || '<p class="mut">Aucun contenu.</p>'}</div>
    ${k.liens.length ? `<div class="card"><h3>Liens et ressources</h3><ul>${k.liens.map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--or)">${esc(l.titre)}</a></li>`).join('')}</ul></div>` : ''}
    ${k.participants.length ? `<div class="card"><h3>Participants (${k.participants.length})</h3><p>${k.participants.map(esc).join(' · ')}</p><p class="mut">Cette liste n’est visible que par les examinateurs.</p></div>` : ''}
    ${k.examens.length ? `<div class="card"><h3>Examens liés</h3><p>${k.examens.map((e) => `<a href="#/editeur/${e.id}" style="color:var(--or)">${esc(e.titre)}</a>`).join(' · ')}</p></div>` : ''}`;
}
async function coursForm(k) {
  const l = await api('cours'), cats = [...new Set(l.map((c) => c.categorie).filter(Boolean))];
  const aujourdhui = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  coursEdit = k ? k.id : null; sale = false;
  return `<p class="mut"><a href="#/cours${k ? '/' + k.id : ''}" style="color:var(--or)">← ${k ? 'Retour au cours' : 'Cours'}</a></p><h1>${k ? 'Modifier le cours' : 'Nouveau cours'}</h1>
    <div class="card"><label for="c-titre">Titre *</label><input id="c-titre" maxlength="150" value="${esc(k ? k.titre : '')}">
      <div class="row"><div style="flex:2"><label for="c-cat">Catégorie</label><input id="c-cat" list="cats" maxlength="60" placeholder="Ex. : Droit, Terrain, Procédure" value="${esc(k ? k.categorie : '')}"><datalist id="cats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
      <div style="flex:1"><label for="c-date">Date du cours</label><input id="c-date" type="date" value="${k ? k.date_cours || '' : aujourdhui}"></div><div style="flex:2"><label for="c-ins">Instructeur</label><input id="c-ins" maxlength="60" value="${esc(k ? k.instructeur_nom : moi.nom_rp)}"></div></div></div>
    <div class="card"><div class="row"><h3 style="margin:0">Contenu du cours</h3><span class="sp"></span><button class="btn sm ghost" data-act="apercu" id="bt-apercu">Aperçu</button></div>
      <textarea id="c-contenu" maxlength="50000" style="min-height:300px" placeholder="Écris ou colle ton cours ici…">${esc(k ? k.contenu : '')}</textarea><div id="c-apercu" class="md" hidden></div>
      <p class="mut">Mise en forme : <code># Titre</code>, <code>## Sous-titre</code>, <code>**gras**</code>, <code>*italique*</code>, listes avec <code>-</code> ou <code>1.</code>, <code>&gt; citation</code>, <code>---</code>, <code>[texte](https://lien)</code>.</p></div>
    <div class="card"><label for="c-liens">Liens et ressources (un par ligne : <code>Titre | https://…</code>)</label><textarea id="c-liens" style="min-height:70px">${esc(k ? k.liens.map((x) => `${x.titre} | ${x.url}`).join('\n') : '')}</textarea>
      <label for="c-part">Participants à ce cours (un nom par ligne, visible par les examinateurs seulement)</label><textarea id="c-part" style="min-height:90px">${esc(k ? k.participants.join('\n') : '')}</textarea>
      ${can('cours_publier') ? `<label class="chk"><input type="checkbox" id="c-pub" ${k && k.publie ? 'checked' : ''}> Publier dans la bibliothèque des candidats</label>` : '<p class="mut">Ton grade ne permet pas encore de publier : ton cours reste interne jusqu’à ce qu’un instructeur confirmé ou supérieur le publie.</p>'}</div>
    <div class="row" style="justify-content:flex-end"><a class="btn ghost" href="#/cours${k ? '/' + k.id : ''}">Annuler</a><button class="btn" data-act="saveCours">Enregistrer</button></div>`;
}
let coursEdit = null;
/* ---------- Copies : liste filtrable ---------- */
let listeCopies = [], cf = '';
function tableCopies(l, simple) {
  if (!l.length) return '';
  return `<div class="tw"><table><thead><tr><th>Candidat</th><th>Examen</th><th>Statut</th><th>Note</th><th>${simple ? 'Rendu' : 'Dernière activité'}</th><th></th></tr></thead><tbody>${l.map((c) => `<tr><td><b>${esc(c.candidat_nom)}</b>${c.candidat_info ? `<div class="mut">${esc(c.candidat_info)}</div>` : ''}</td><td>${esc(c.titre)}</td><td>${pill(c)}${c.sorties ? ` <span class="pill" style="--c:#e0b84c" title="Le candidat a quitté la page ${c.sorties} fois">⚠ ${c.sorties}</span>` : ''}</td>
    <td>${c.note_finale !== null ? `${Number(c.note_finale)}/${Number(c.note_max)}${c.mention ? ' · ' + esc(c.mention) : ''}` : '—'}</td><td class="mut">${fmt(c.soumis_le || c.commence_le)}</td><td><a class="btn sm ghost" href="#/copie/${c.id}">${c.statut === 'soumis' ? 'Corriger' : 'Ouvrir'}</a></td></tr>`).join('')}</tbody></table></div>`;
}
function filtrerCopies() {
  const q = ($('#rech').value || '').trim().toLowerCase(), tri = $('#tri').value;
  let l = listeCopies.filter((c) => (!cf || c.statut === cf) && (!q || `${c.candidat_nom} ${c.candidat_info} ${c.code || ''}`.toLowerCase().includes(q)));
  if (tri === 'nom') l = [...l].sort((a, b) => a.candidat_nom.localeCompare(b.candidat_nom, 'fr'));
  else if (tri === 'note') l = [...l].sort((a, b) => (b.note_finale === null ? -1 : b.note_finale / b.note_max) - (a.note_finale === null ? -1 : a.note_finale / a.note_max));
  $('#liste').innerHTML = l.length ? `<p class="mut">${l.length} copie(s)</p>` + tableCopies(l) : '<p class="mut">Aucune copie.</p>';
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
      <select data-i="${i}" data-f="type" aria-label="Type">${opts(TYPES, q.type)}</select><span class="sp"></span><label class="row" style="gap:6px">Points <input type="number" min="0" max="100" step="0.5" value="${Number(q.points) || 0}" data-i="${i}" data-f="points"></label>
      <button class="btn sm ghost" data-act="qup" data-i="${i}" aria-label="Monter">▲</button><button class="btn sm ghost" data-act="qdown" data-i="${i}" aria-label="Descendre">▼</button></div>
      <textarea maxlength="1000" placeholder="Énoncé de la question" aria-label="Énoncé" data-i="${i}" data-f="enonce" style="min-height:60px">${esc(q.enonce)}</textarea>
      ${choix ? `<div class="mut" style="margin:4px 0 8px">${q.type === 'unique' ? 'Coche la bonne réponse' : 'Coche toutes les bonnes réponses'} (correction automatique)</div>
        ${q.options.map((o, j) => `<div class="opt"><input type="${q.type === 'unique' ? 'radio' : 'checkbox'}" name="b${i}" ${q.bonnes.includes(j) ? 'checked' : ''} data-i="${i}" data-j="${j}" data-f="bonne" aria-label="Bonne réponse">
          <input type="text" maxlength="300" placeholder="Option ${j + 1}" value="${esc(o)}" data-i="${i}" data-j="${j}" data-f="opt"><button class="btn sm ghost" data-act="delopt" data-i="${i}" data-j="${j}" ${q.options.length <= 2 ? 'disabled' : ''} aria-label="Retirer">×</button></div>`).join('')}
        <button class="btn sm ghost" data-act="addopt" data-i="${i}" ${q.options.length >= 12 ? 'disabled' : ''}>+ Option</button>` : `<div class="mut">Réponse ${q.type === 'texte' ? 'courte' : 'longue'} : tu la corriges à la main.</div>`}
      <input maxlength="500" placeholder="Explication affichée dans le résultat (facultatif)" aria-label="Explication" data-i="${i}" data-f="explication" value="${esc(q.explication || '')}" style="margin-top:10px">
      <div class="row"><label class="chk" style="margin:0"><input type="checkbox" ${q.obligatoire ? 'checked' : ''} data-i="${i}" data-f="oblig"> Réponse obligatoire</label><span class="sp"></span>
        <button class="btn sm ghost" data-act="dupq" data-i="${i}">Dupliquer</button><button class="btn sm red" data-act="delq" data-i="${i}">Supprimer</button></div></div>`;
  }).join('');
  majTotal();
}
const deplacer = (de, vers) => { if (de !== vers) { const [q] = ed.questions.splice(de, 1); ed.questions.splice(vers, 0, q); sale = true; } renderQs(); };
async function enregistrer() {
  ed.titre = $('#f-titre').value; ed.description = $('#f-desc').value;
  const d = $('#f-duree').value; ed.duree_min = d === '' ? null : Number(d); ed.seuil = Number($('#f-seuil').value);
  ed.ouvert = $('#f-ouvert').checked; ed.date_limite = $('#f-date').value ? new Date($('#f-date').value).toISOString() : null; ed.info_label = $('#f-info').value; ed.une_tentative = $('#f-une').checked;
  ed.cours_ids = [...document.querySelectorAll('[data-cours]:checked')].map((i) => Number(i.dataset.cours));
  ed.melanger = $('#f-mel').checked; ed.resultat_auto = $('#f-auto').checked; ed.montrer_corrections = $('#f-corr').checked;
  const r = await api(edId ? 'examens/' + encodeURIComponent(edId) : 'examens', edId ? 'PUT' : 'POST', ed);
  sale = false; return r;
}

/* ---------- Correction ---------- */
let c = null, notes = {}, comm = {}, mention = '', commGen = '', mTouchee = false;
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
  return `<p class="mut"><a href="#/copies${c.examen_id ? '?examen=' + c.examen_id : ''}" style="color:var(--or)">← Copies</a></p><div class="row"><h1 style="margin:0">${esc(c.candidat_nom)}</h1>${pill(c)}${c.sorties ? `<span class="pill" style="--c:#e0b84c">⚠ ${c.sorties} sortie(s) de la page</span>` : ''}</div>
    <p class="mut">${esc(c.titre)}${c.candidat_info ? ' · ' + esc(c.candidat_info) : ''} · code ${esc(c.code || '—')}</p>
    <div class="card"><p class="mut">${c.commence_le ? 'Commencé le ' + fmt(c.commence_le) : ''}${c.soumis_le ? ' · rendu le ' + fmt(c.soumis_le) : ''}</p>
      <div class="row">${c.statut !== 'commence' ? `<a class="btn sm ghost" href="api/copies/${c.id}/pdf">Exporter en PDF</a>` : ''}<button class="btn sm ghost" data-act="copierlien" data-l="${esc(c.lien)}">Copier le lien de la copie</button>${can('examens_autres') ? '<button class="btn sm red" data-act="suppCopie">Supprimer la copie</button>' : ''}</div></div>
    ${c.statut === 'commence' ? `<p class="mut">${c.expiree ? 'Le candidat n’a pas rendu sa copie dans le temps imparti.' : 'Le candidat est en train de passer l’examen.'} Recharge la page pour voir l’avancement.</p>` : correction()}`;
}
function correction() {
  return `${c.questions.map((q, i) => { const rep = reponse(q), auto = q.type === 'unique' || q.type === 'multiple';
    return `<div class="card"><div class="row"><b>${i + 1}.</b><span class="pill" style="--c:${auto ? '#8fbf6a' : '#e0b84c'}">${auto ? 'Correction automatique' : 'À corriger à la main'}</span><span class="sp"></span><span class="mut">${Number(q.points)} pt(s)</span></div>
      <p>${esc(q.enonce)}</p><div class="ans ${rep ? '' : 'vide'}">${rep ? esc(rep) : 'Pas de réponse'}</div>${auto ? `<p class="mut">Attendu : ${esc((q.bonnes || []).map((k) => q.options[k]).join(', ') || 'non défini')}</p>` : ''}
      <div class="row" style="margin-top:10px"><label class="row" style="gap:6px">Points <input type="number" style="width:90px" min="0" max="${Number(q.points)}" step="0.5" data-q="${q.id}" data-k="note" value="${notes[q.id] ?? ''}"> / ${Number(q.points)}</label>
        <button class="btn sm ghost" data-act="max" data-q="${q.id}">Note maximale</button><input maxlength="1000" placeholder="Commentaire pour le candidat (facultatif)" aria-label="Commentaire" data-q="${q.id}" data-k="comm" value="${esc(comm[q.id] || '')}" style="flex:2"></div></div>`; }).join('')}
    <div class="card"><h3>Résultat</h3><p style="font-size:22px;margin:0"><b id="tot"></b></p><p class="mut" id="seuil" style="margin:0 0 12px"></p>
      <label for="mention">Mention</label><select id="mention"><option value="">— Choisir —</option>${opts(['Admis', 'Ajourné', 'Sans mention'].map((m) => [m, m]), mention)}</select>
      <label for="cg">Commentaire général (visible par le candidat)</label><textarea id="cg" maxlength="2000">${esc(commGen)}</textarea>
      <div class="row" style="justify-content:flex-end">${c.resultat_rendu ? '<button class="btn ghost" data-act="retirer">Retirer le résultat</button><button class="btn" data-act="rendre">Mettre à jour le résultat</button>'
        : `<button class="btn ghost" data-act="brouillon">Enregistrer le brouillon</button><button class="btn ${c.suivante ? 'ghost' : ''}" data-act="rendre">Rendre le résultat</button>${c.suivante ? '<button class="btn" data-act="rendresuivante">Rendre et copie suivante →</button>' : ''}`}</div></div>`;
}
function majTotalCopie() {
  const t = total(), m = maxPts(), p = m ? Math.round((t / m) * 100) : 0;
  $('#tot').textContent = `${t} / ${m} (${p} %)`; $('#seuil').textContent = `Seuil de réussite : ${c.seuil} % — ${p >= c.seuil ? 'atteint' : 'non atteint'}`;
  if (!mTouchee) { mention = p >= c.seuil ? 'Admis' : 'Ajourné'; $('#mention').value = mention; }
}
async function enregistrerCorrection(rendre, suivante) {
  await api(`copies/${c.id}/corriger`, 'POST', { notes, commentaires: comm, mention, commentaire: commGen, rendre });
  toast(rendre ? 'Résultat rendu : le candidat le voit avec son code.' : 'Brouillon enregistré.');
  if (rendre && suivante && c.suivante) location.hash = '#/copie/' + c.suivante; else route();
}

/* ---------- Actions ---------- */
const ACT = {
  tab(b) { modeAuth = b.dataset.t; $('#fc').hidden = modeAuth !== 'c'; $('#fi').hidden = modeAuth !== 'i'; $('#tc').className = 'btn sm' + (modeAuth === 'c' ? '' : ' ghost'); $('#ti').className = 'btn sm' + (modeAuth === 'i' ? '' : ' ghost'); },
  async valider() {
    $('#er').textContent = '';
    try {
      if (modeAuth === 'c') { await api('connexion', 'POST', { username: $('#u').value, mot_de_passe: $('#p').value }); boot(); }
      else { await api('inscription', 'POST', { username: $('#iu').value, nom_rp: $('#in').value, mot_de_passe: $('#ip').value }); $('#er').style.color = 'var(--or)'; $('#er').textContent = 'Inscription envoyée : un responsable doit la valider.'; }
    } catch (e) { $('#er').style.color = ''; $('#er').textContent = e.message; }
  },
  copierlien: (b) => copier(b.dataset.l),
  partager: (b) => { if (navigator.share) navigator.share({ title: b.dataset.t, url: b.dataset.l }).catch(() => {}); else copier(b.dataset.l); },
  ouvrir: (b) => run(async () => { await api(`examens/${b.dataset.id}/ouvrir`, 'POST', { ouvert: b.dataset.o === '1' }); toast(b.dataset.o === '1' ? 'Accès ouvert : le lien fonctionne.' : 'Accès fermé.'); route(); }),
  dupliquer: (b) => run(async () => { await api(`examens/${b.dataset.id}/dupliquer`, 'POST'); toast('Examen dupliqué (fermé).'); route(); }),
  suppExamen: (b) => run(async () => { if (confirm('Supprimer cet examen ? Son lien ne fonctionnera plus. Les copies déjà rendues sont conservées.')) { await api(`examens/${b.dataset.id}`, 'DELETE'); route(); } }),
  viderCopies: (b) => run(async () => { if (confirm('Supprimer TOUTES les copies de cet examen ? Cette action est définitive.')) { const r = await api(`examens/${b.dataset.id}/copies`, 'DELETE'); toast(`${r.supprimees} copie(s) supprimée(s).`); route(); } }),
  addq(b) { const t = b.dataset.t, q = { type: t, enonce: '', points: 1, obligatoire: false, explication: '', options: t === 'unique' || t === 'multiple' ? ['', ''] : [], bonnes: [] }; ed.questions.push(q); sale = true; renderQs(); const k = document.querySelectorAll('.q'); const d = k[k.length - 1]; if (d) { d.scrollIntoView({ behavior: 'smooth', block: 'center' }); d.querySelector('textarea').focus(); } },
  qup(b) { const i = Number(b.dataset.i); if (i > 0) deplacer(i, i - 1); },
  qdown(b) { const i = Number(b.dataset.i); if (i < ed.questions.length - 1) deplacer(i, i + 1); },
  dupq(b) { const i = Number(b.dataset.i), k = JSON.parse(JSON.stringify(ed.questions[i])); delete k.id; ed.questions.splice(i + 1, 0, k); sale = true; renderQs(); },
  delq(b) { const i = Number(b.dataset.i); if (!ed.questions[i].enonce.trim() || confirm('Supprimer cette question ?')) { ed.questions.splice(i, 1); sale = true; renderQs(); } },
  addopt(b) { const q = ed.questions[Number(b.dataset.i)]; if (q.options.length < 12) { q.options.push(''); renderQs(); } },
  delopt(b) { const q = ed.questions[Number(b.dataset.i)], j = Number(b.dataset.j); if (q.options.length > 2) { q.options.splice(j, 1); q.bonnes = q.bonnes.filter((x) => x !== j).map((x) => (x > j ? x - 1 : x)); renderQs(); } },
  saveEx: () => run(async () => { await enregistrer(); toast('Examen enregistré.'); location.hash = '#/examens'; }),
  apercu() { const t = $('#c-contenu'), a = $('#c-apercu'), on = a.hidden; a.hidden = !on; t.hidden = on; if (on) a.innerHTML = md(t.value) || '<p class="mut">Rien à afficher.</p>'; $('#bt-apercu').textContent = on ? 'Modifier' : 'Aperçu'; },
  saveCours: () => run(async () => {
    const liens = $('#c-liens').value.split('\n').map((x) => x.trim()).filter(Boolean).map((x) => { const i = x.indexOf('|'); return i > -1 ? { titre: x.slice(0, i).trim(), url: x.slice(i + 1).trim() } : { titre: x, url: x }; });
    const body = { titre: $('#c-titre').value, categorie: $('#c-cat').value, date_cours: $('#c-date').value || null, instructeur_nom: $('#c-ins').value, contenu: $('#c-contenu').value, liens, participants: $('#c-part').value.split('\n'), publie: $('#c-pub') ? $('#c-pub').checked : false };
    const r = await api(coursEdit ? 'cours/' + coursEdit : 'cours', coursEdit ? 'PUT' : 'POST', body);
    sale = false; toast('Cours enregistré.'); location.hash = '#/cours/' + r.id;
  }),
  publierCours: (b) => run(async () => { await api(`cours/${b.dataset.id}/publier`, 'POST', { publie: b.dataset.p === '1' }); toast(b.dataset.p === '1' ? 'Cours publié.' : 'Cours repassé en interne.'); route(); }),
  suppCours: (b) => run(async () => { if (confirm('Supprimer ce cours ? Il disparaît aussi de la bibliothèque des candidats.')) { await api(`cours/${b.dataset.id}`, 'DELETE'); location.hash = '#/cours'; } }),
  suppCopie: () => run(async () => { if (confirm('Supprimer définitivement cette copie ?')) { await api(`copies/${c.id}`, 'DELETE'); location.hash = '#/copies'; } }),
  max(b) { const q = c.questions.find((x) => x.id === b.dataset.q); notes[q.id] = Number(q.points); document.querySelector(`[data-k="note"][data-q="${q.id}"]`).value = q.points; majTotalCopie(); },
  brouillon: () => run(() => enregistrerCorrection(false)),
  rendre: () => run(() => enregistrerCorrection(true)),
  rendresuivante: () => run(() => enregistrerCorrection(true, true)),
  retirer: () => run(async () => { if (confirm('Retirer le résultat ? Le candidat ne le verra plus.')) { await api(`copies/${c.id}/retirer-resultat`, 'POST'); route(); } }),
  compte: (b) => run(async () => { const g = document.querySelector(`.gradesel[data-id="${b.dataset.id}"]`); await api('comptes/' + b.dataset.id, 'PUT', { statut: b.dataset.s, role: b.dataset.s === 'actif' && g ? g.value : undefined }); toast('Compte mis à jour.'); await refreshMoi(); route(); }),
  suppCompte: (b) => run(async () => {
    if (!confirm(`Supprimer définitivement le compte de ${b.dataset.n} ?\n\nIl ne pourra plus se connecter. Ses cours, examens et corrections sont conservés (son nom reste affiché comme auteur).`)) return;
    await api('comptes/' + b.dataset.id, 'DELETE'); toast('Compte supprimé.'); await refreshMoi(); route();
  }),
  saveProfil: () => run(async () => { await api('moi', 'PUT', { nom_rp: $('#pn').value, mot_de_passe: $('#pm').value }); await refreshMoi(); toast('Profil enregistré.'); }),
  async logout() { await api('deconnexion', 'POST'); moi = null; boot(); },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (b && ACT[b.dataset.act]) { if (b.tagName !== 'A') e.preventDefault(); ACT[b.dataset.act](b); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.target.id === 'u' || e.target.id === 'p' || e.target.id === 'iu' || e.target.id === 'in' || e.target.id === 'ip')) ACT.valider(); });
document.addEventListener('input', (e) => {
  const t = e.target, f = t.dataset.f, i = Number(t.dataset.i);
  if (f && ed && !Number.isNaN(i)) {
    const q = ed.questions[i]; if (!q) return;
    if (f === 'enonce') q.enonce = t.value; else if (f === 'explication') q.explication = t.value; else if (f === 'points') q.points = t.value === '' ? 0 : parseFloat(t.value); else if (f === 'opt') q.options[Number(t.dataset.j)] = t.value;
    sale = true; majTotal(); return;
  }
  if (t.dataset.k === 'note') { if (t.value === '') delete notes[t.dataset.q]; else notes[t.dataset.q] = parseFloat(t.value); majTotalCopie(); }
  else if (t.dataset.k === 'comm') comm[t.dataset.q] = t.value;
  else if (t.id === 'cg') commGen = t.value;
  else if (t.id === 'rech') filtrerCopies();
  else if (t.id === 'rechc') filtrerCours();
  else if (t.id && (t.id.startsWith('f-') || t.id.startsWith('c-'))) sale = true;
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
  else if (t.id === 'tri') filtrerCopies();
  else if (t.id === 'selcat' || t.id === 'nonpub') filtrerCours();
  else if (t.classList.contains('gradesel')) run(async () => { await api('comptes/' + t.dataset.id, 'PUT', { role: t.value }); toast('Grade modifié.'); });
  else if (t.dataset.cours) sale = true;
  else if (t.id === 'selex') location.hash = '#/copies?' + (t.value ? 'examen=' + t.value + '&' : '') + 'f=' + cf;
  else if (t.id && t.id.startsWith('f-')) sale = true;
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
  $('#top').innerHTML = `<span class="logo">📜 Examens de Suna</span><a href="#/" class="${h === '#/' || h === '#' ? 'on' : ''}">Accueil</a>${can('examens') ? `<a href="#/examens" class="${on('#/examens') || on('#/editeur') || on('#/stats')}">Examens</a><a href="#/copies" class="${on('#/copies') || on('#/copie')}">Copies</a>` : ''}<a href="#/cours" class="${on('#/cours')}">Cours</a>
    ${can('comptes') ? `<a href="#/comptes" class="${on('#/comptes')}">Comptes${enAttente ? `<span class="dot">${enAttente}</span>` : ''}</a>` : ''}${can('journal') ? `<a href="#/journal" class="${on('#/journal')}">Journal</a>` : ''}<a href="#/profil" class="${on('#/profil')}">Profil</a><span class="sp"></span><span class="mut" title="${esc(moi.nom_rp)}">${esc(moi.grade)}</span><a href="#" data-act="logout">Déconnexion</a>`;
}
async function route() {
  if (!moi) return;
  if (sale && !confirm('Quitter sans enregistrer les modifications ?')) return;
  sale = false;
  const [path, qs] = (location.hash || '#/').slice(1).split('?');
  const a = path.split('/').filter(Boolean), nom = a[0] || 'accueil';
  const REQUIS = { examens: 'examens', editeur: 'examens', copies: 'examens', copie: 'examens', stats: 'examens', comptes: 'comptes', journal: 'journal' };
  const v = VUES[nom] && (!REQUIS[nom] || can(REQUIS[nom])) ? nom : 'accueil';
  header(); apres = null;
  try { $('#app').innerHTML = await VUES[v](a, new URLSearchParams(qs || '')); if (apres) apres(); window.scrollTo(0, 0); } catch (e) { $('#app').innerHTML = `<div class="card"><p class="err">${esc(e.message)}</p></div>`; }
}
window.addEventListener('hashchange', route);
async function boot() {
  const d = await fetch('api/moi').then((r) => r.json()).catch(() => ({}));
  moi = d.compte || null; enAttente = d.en_attente || 0;
  if (!moi) return authView();
  route();
}
boot();
