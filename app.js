const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pct = v => v == null ? '—' : Math.round(v * 100) + '%';
const br = d => d ? d.split('-').reverse().join('/') : '—';
const TABS = { plano: 'Plano do dia', edital: 'Edital', bateria: 'Baterias', fila: 'Performance por tópico', roi: 'ROI', caderno: 'Enciclopédia', simulado: 'Simulados' };
const TIPOS = { desconhecimento: '#desconhecimento', esquecimento: '#esquecimento', teoria: '#teoria', pegadinha: '#pegadinha', desatencao: '#desatenção', lei_seca: '#lei_seca' };
// motivos de uma questão ir para revisão: os tipos de erro e o chute consciente (acertou sem saber)
const MOTIVOS = [...Object.values(TIPOS), '#chute_consciente'];
// quantas vezes cada motivo aparece (questão repetida conta cada vez)
const contarMotivos = qs => MOTIVOS.map(m => [m, qs.filter(q => q.motivo === m).reduce((s, q) => s + (q.vezes || 1), 0)]).filter(x => x[1]);
const tudo = { editais: [], nodes: [], baterias: [], simulados: [], agenda: [], artigos: [] };
const COM_EDITAL = ['nodes', 'simulados', 'agenda'];
let atual = null; // edital selecionado
try { atual = localStorage.getItem('edital'); } catch {}
const doEdital = x => x.edital_id === atual;
// db = só o que pertence ao edital selecionado
const db = {
  get nodes() { return tudo.nodes.filter(doEdital); },
  get simulados() { return tudo.simulados.filter(doEdital); },
  get agenda() { return tudo.agenda.filter(doEdital); },
  get baterias() { const ids = new Set(this.nodes.map(n => n.id)); return tudo.baterias.filter(b => ids.has(b.node_id)); }
};
const guardarEscolha = () => { try { localStorage.setItem('edital', atual); } catch {} };
let semana = null, diaSel = null, temaSel = null, editando = false, tab = 'plano', alvo = null, timer = null, fim = 0;
const sb = CONFIG.url && CONFIG.key ? supabase.createClient(CONFIG.url, CONFIG.key) : null;

/* ---------- armazenamento ---------- */
const salvarLocal = () => localStorage.setItem('estudos', JSON.stringify(tudo));
const checar = ({ error }) => { if (error) { alert('Erro ao salvar: ' + error.message); throw error; } };
async function carregar() {
  if (!sb) { try { Object.assign(tudo, JSON.parse(localStorage.getItem('estudos') || '{}')); } catch {} return; }
  for (const t of Object.keys(tudo)) {
    let todos = [];
    for (let i = 0; ; i += 1000) {
      const r = await sb.from(t).select('*').order('id').range(i, i + 999);
      checar(r); todos = todos.concat(r.data);
      if (r.data.length < 1000) break;
    }
    tudo[t] = todos;
  }
}
async function inserir(t, linha) {
  linha.id = crypto.randomUUID();
  if (COM_EDITAL.includes(t)) linha.edital_id = atual;
  if (sb) checar(await sb.from(t).insert(linha));
  tudo[t].push(linha); if (!sb) salvarLocal();
  return linha;
}
async function atualizar(t, id, dados) {
  if (sb) checar(await sb.from(t).update(dados).eq('id', id));
  Object.assign(tudo[t].find(x => x.id === id), dados); if (!sb) salvarLocal();
}
async function apagar(t, id) {
  if (sb) checar(await sb.from(t).delete().eq('id', id));
  if (t === 'nodes') {
    const fora = new Set([id]);
    let n; do { n = fora.size; tudo.nodes.forEach(x => fora.has(x.parent_id) && fora.add(x.id)); } while (fora.size > n);
    tudo.nodes = tudo.nodes.filter(x => !fora.has(x.id));
    tudo.baterias = tudo.baterias.filter(x => !fora.has(x.node_id));
  } else {
    tudo[t] = tudo[t].filter(x => x.id !== id);
    if (t === 'editais') {
      COM_EDITAL.forEach(c => tudo[c] = tudo[c].filter(x => x.edital_id !== id));
      const ficam = new Set(tudo.nodes.map(n => n.id));
      tudo.baterias = tudo.baterias.filter(b => ficam.has(b.node_id));
    }
  }
  if (!sb) salvarLocal();
}

/* ---------- árvore ---------- */
const niveis = n => { const l = []; for (let p = tudo.nodes.find(x => x.id === n.parent_id); p?.parent_id; p = tudo.nodes.find(x => x.id === p.parent_id)) l.unshift(p); return l; };
const porNome = (a, b) => a.nome.localeCompare(b.nome, 'pt');
const filhos = id => db.nodes.filter(n => (n.parent_id || null) === id).sort((a, b) => a.nome.localeCompare(b.nome, 'pt'));
const caminho = n => n.parent_id ? caminho(tudo.nodes.find(x => x.id === n.parent_id)) + ' > ' + n.nome : n.nome;
const folhas = () => db.nodes.filter(n => !db.nodes.some(f => f.parent_id === n.id))
  .map(n => ({ n, st: estado(n, db.baterias) }));
const opcoes = () => folhas().sort((a, b) => caminho(a.n).localeCompare(caminho(b.n), 'pt'))
  .map(({ n }) => `<option value="${n.id}" ${n.id === alvo ? 'selected' : ''}>${esc(caminho(n))}</option>`).join('');

// apaga o edital escolhido, com tópicos, baterias, plano e simulados; exige digitar o nome
async function excluirEdital() {
  const id = atual, nome = nomeEdital();
  if (tudo.editais.length < 2) return alert('Este é o único edital. Crie outro antes de excluí-lo.');
  const nos = db.nodes, questoes = nos.reduce((s, n) => s + (n.questoes || []).length, 0);
  const ligados = nos.filter(n => (n.tags || []).some(t => t !== id)).length;
  const digitado = prompt(`Excluir o edital "${nome}"? Não dá para desfazer.\n\nSerão apagados: ${nos.length} itens do edital, ${questoes} questão(ões), ${db.baterias.length} bateria(s), ${db.agenda.length} evento(s) do plano e ${db.simulados.length} simulado(s).`
    + (ligados ? `\n\nAtenção: ${ligados} tópico(s) também estão marcados em outro edital e serão apagados.` : '')
    + `\n\nPara confirmar, digite o nome do edital:`);
  if (digitado == null) return;
  if (digitado.trim() !== nome) return alert('O nome não confere. Nada foi excluído.');
  await apagar('editais', id);
  // tira a marca do edital apagado do que ficou nos outros
  for (const n of tudo.nodes) {
    const dados = {};
    if ((n.tags || []).includes(id)) dados.tags = n.tags.filter(t => t !== id);
    if ((n.questoes || []).some(q => q.editais?.includes(id))) dados.questoes = n.questoes.map(q => q.editais?.includes(id) ? { ...q, editais: q.editais.filter(e => e !== id) } : q);
    if (Object.keys(dados).length) await atualizar('nodes', n.id, dados);
  }
  atual = (tudo.editais.find(e => e.nome === 'Banco Central') || tudo.editais[0]).id;
  guardarEscolha(); diaSel = semana = alvo = temaSel = abertos = artigoTag = null; fecharWiki(); filtroWiki = ''; irPara(); desenhar();
}

async function importar(texto) {
  for (const linha of texto.split('\n')) {
    const [rota, peso] = linha.split('|');
    const partes = rota.split('>').map(s => s.trim()).filter(Boolean);
    if (partes.length > 4) { alert('Máximo de 4 níveis: ' + linha); continue; }
    let pai = null;
    for (let i = 0; i < partes.length; i++) {
      const p = Math.min(5, Math.max(1, parseInt(peso) || 3));
      let no = filhos(pai).find(x => x.nome.toLowerCase() === partes[i].toLowerCase());
      if (!no) no = await inserir('nodes', { parent_id: pai, nome: partes[i], peso: p, nota: '' });
      else if (i === partes.length - 1 && peso) await atualizar('nodes', no.id, { peso: p });
      pai = no.id;
    }
  }
}

/* ---------- apoio ---------- */
// padroniza o assunto em tag: minúsculas, "_" no lugar de espaços e pontuação; reaproveita a grafia de uma tag já existente
const legivel = t => t.replace(/^#/, '').replace(/_/g, ' ');
const chaveTag = t => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const assuntos = () => [...new Set(tudo.nodes.flatMap(n => (n.questoes || []).map(q => q.assunto).filter(Boolean)))].sort((a, b) => a.localeCompare(b, 'pt'));
const tagDe = texto => '#' + texto.normalize('NFC').toLocaleLowerCase('pt-BR').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');
const padronizar = texto => {
  const chave = chaveTag(texto);
  if (!chave) return '';
  return assuntos().find(t => chaveTag(t) === chave) || tagDe(texto);
};
// cabeçalho de uma questão guardada: tag do assunto, link no TEC pelo ID e, nas antigas, o enunciado
const idLimpo = ref => { const t = (ref || '').trim(); return t.match(/\/questoes\/(\d+)/)?.[1] || t.match(/^\D{0,3}(\d+)$/)?.[1] || t; };
const linkID = q => /^\d+$/.test(idLimpo(q.ref))
  ? `<a href="https://www.tecconcursos.com.br/questoes/${idLimpo(q.ref)}" target="_blank" rel="noopener" title="Abrir a questão no TEC">#${idLimpo(q.ref)} ↗</a>`
  : q.ref ? `<span class="mu">#${esc(idLimpo(q.ref))}</span>` : '';

const campo = (rotulo, nome, extra = 'type="number" min="0" value="0"') =>
  `<label>${rotulo}<input name="${nome}" ${extra}></label>`;
const vazio = '<div class="card">Cadastre primeiro o seu edital na aba <b>Edital</b>.</div>';
const links = t => esc(t).replace(/https:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener">abrir</a>`);
const dm = d => br(d).slice(0, 5);
const semAcento = s => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const raizDe = n => n.parent_id ? raizDe(tudo.nodes.find(x => x.id === n.parent_id)) : n;
const partesNome = n => { const [, codigo = '', titulo = n.nome] = n.nome.match(/^([A-Z]\d{2}) (.*)$/) || []; return { codigo, titulo }; };
const nomeEdital = () => tudo.editais.find(e => e.id === atual)?.nome || '';

async function importarAgenda(eventos) {
  const chave = e => `${e.data}|${e.inicio || ''}|${e.titulo}`;
  const ja = new Set(db.agenda.map(chave));
  const novos = eventos.filter(e => !ja.has(chave(e))).map(e => ({
    id: crypto.randomUUID(), edital_id: atual, data: e.data, inicio: e.inicio || '', titulo: e.titulo, descricao: e.descricao || '', feito: false
  }));
  if (sb && novos.length) checar(await sb.from('agenda').insert(novos));
  tudo.agenda.push(...novos); if (!sb) salvarLocal();
}

// atividades extras coladas como texto: data | horário | título | código | link (só data e título são obrigatórios)
const lerAtividades = texto => {
  const eventos = [], erros = [];
  texto.split('\n').forEach((linha, i) => {
    if (!linha.trim()) return;
    const [quando, ...resto] = linha.split('|').map(x => x.trim());
    const [, d, m, a] = quando.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/) || [];
    let inicio = '', codigo = '', link = ''; const titulo = [], extras = [];
    for (const p of resto.filter(Boolean)) {
      const campo = p.match(/^(disciplina|tipo|prioridade|relev[aâ]ncia|tempo|desempenho|ref|c[oó]digo)\s*:\s*(.+)$/i);
      if (campo) { const k = semAcento(campo[1]); extras.push(`${CAMPOS_META[k === 'codigo' ? 'ref' : k]}: ${campo[2]}`); continue; }
      const h = p.match(/^([01]?\d|2[0-3])[:h]([0-5]\d)$/);
      if (h && !inicio) inicio = `${h[1].padStart(2, '0')}:${h[2]}`;
      else if (/^[A-Z]\d{2}$/i.test(p) && !codigo) codigo = p.toUpperCase();
      else if (/^https?:\/\/\S+$/i.test(p) && !link) link = p;
      else titulo.push(p);
    }
    // sem ano: usa o que deixa a data mais perto de hoje (02/01 digitado em dezembro é do ano seguinte)
    const data = d && (a ? [+a] : [-1, 0, 1].map(x => +hoje().slice(0, 4) + x))
      .map(ano => `${ano}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`)
      .filter(x => !isNaN(Date.parse(x)) && new Date(x).toISOString().startsWith(x))
      .sort((x, y) => Math.abs(Date.parse(x) - Date.parse(hoje())) - Math.abs(Date.parse(y) - Date.parse(hoje())))[0];
    if (!data || !titulo.length) return erros.push(`Linha ${i + 1}: ${!data ? 'data inválida (use dia/mês)' : 'falta o título'}`);
    eventos.push({ data, inicio, titulo: titulo.join(' | '), descricao: [[codigo, link].filter(Boolean).join(' '), ...extras].filter(Boolean).join('\n') });
  });
  return { eventos, erros };
};
const formExtras = () => `<details class="extras"><summary>Importar atividades extras</summary>
  <form id="f-extras"><label>Uma atividade por linha: data | título | código do tema | link. Só data e título são obrigatórios.<br>Campos opcionais, em qualquer ordem: disciplina: · tipo: · prioridade: · relevância: (1 a 5) · tempo: · ref:
  <textarea name="linhas" rows="6" required placeholder="04/01 | [LC 227/2026] PAT do IBS | disciplina: Reforma Tributária | tipo: Teoria | prioridade: Indispensável | relevância: 5 | tempo: 01h00 | ref: RETRI.4545.145003"></textarea></label>
  <button class="pri">Importar</button></form></details>`;

// questão repetida = mesmo ID já guardado em algum tema
const repetida = ref => ref && tudo.nodes.flatMap(n => (n.questoes || []).map((q, i) => ({ n, q, i }))).filter(x => idLimpo(x.q.ref) === idLimpo(ref));
/* ---------- plano do dia: cada evento da agenda vira uma ou mais atividades ---------- */
// bateria registrada no dia da atividade, ou depois dele e antes da próxima atividade do mesmo caderno
const feitaPelaBateria = (e, no) => {
  const codigo = new RegExp(`\\b${no.nome.split(' ')[0]}\\b`);
  const proxima = db.agenda.filter(x => x.data > e.data && !x.titulo.startsWith('Revisão BCB') && codigo.test(x.descricao)).map(x => x.data).sort()[0];
  return db.baterias.some(b => b.node_id === no.id && b.data >= e.data && (!proxima || b.data < proxima));
};
const CAMPOS_META = { disciplina: 'Disciplina', tipo: 'Tipo', prioridade: 'Prioridade', relevancia: 'Relevância', tempo: 'Tempo', desempenho: 'Desempenho', ref: 'Ref' };
const linhaMeta = /^(Disciplina|Tipo|Prioridade|Relevância|Tempo|Desempenho|Ref): *(.*)$/gm;
const atividades = e => {
  const meta = Object.fromEntries([...e.descricao.matchAll(linhaMeta)].map(m => [m[1], m[2].trim()]));
  const desc = e.descricao.replace(linhaMeta, '').trim();
  const nos = db.nodes, achar = c => nos.find(n => n.nome.startsWith(c + ' '));
  const comLink = [...desc.matchAll(/^([A-Z]\d{2}) ([^:\n]*):\s*(https?:\S+)/gm)].map(([, codigo, titulo, link]) => ({ codigo, titulo, link }));
  const url = desc.match(/https?:\/\/\S+/)?.[0] || '';
  const codigos = comLink.length ? comLink : [...new Set(desc.match(/\b[A-Z]\d{2}\b/g) || [])].filter(c => achar(c) || /^[PIRLBGESAMQD]/.test(c)).map(codigo => ({ codigo, link: url }));
  const ref = meta.Ref?.match(/\.([A-Z]\d{2})$/)?.[1];
  const itens = codigos.length ? codigos : [{ codigo: ref && achar(ref) ? ref : '', link: url }];
  return itens.map((i, k) => {
    const no = i.codigo && achar(i.codigo);
    // "Área – Tópico" vira só o tópico: a área já aparece embaixo
    const nomeNo = no ? partesNome(no).titulo : '';
    const titulo = i.titulo || (no && (itens.length > 1 || e.titulo.endsWith(' – ' + nomeNo)) ? nomeNo : e.titulo.replace(/^BCB P3 – /, ''));
    const area = [e.inicio, no ? raizDe(no).nome : ''].filter(Boolean).join(' · ');
    const chave = i.codigo || String(k);
    const manual = !!(e.feito || (e.feitos || []).includes(chave));
    const bateria = !!no && feitaPelaBateria(e, no);
    return { ...i, ev: e, chave, no, titulo, area, nota: codigos.length ? '' : desc, meta, manual, bateria, feito: manual || bateria, todas: itens.length };
  });
};
// Os eventos D+1/D+7/D+30 da agenda ficam de fora: a revisão vem das baterias.
const doPlano = d => db.agenda.filter(e => e.data === d && !e.titulo.startsWith('Revisão BCB'))
  .sort((a, b) => a.inicio.localeCompare(b.inicio) || a.titulo.localeCompare(b.titulo)).flatMap(atividades);
// O que ficou sem fazer em dias anteriores entra no dia de hoje.
const marcadasAgora = new Set(); // atrasada marcada nesta visita continua na tela, para poder desfazer
const atrasadas = () => db.agenda.filter(e => e.data < hoje() && !e.titulo.startsWith('Revisão BCB'))
  .sort((a, b) => a.data.localeCompare(b.data) || a.inicio.localeCompare(b.inicio) || a.titulo.localeCompare(b.titulo)).flatMap(atividades)
  .filter(t => !t.feito || marcadasAgora.has(t.ev.id + t.chave));
const doDiaComAtraso = d => d === hoje() ? [...atrasadas(), ...doPlano(d)] : doPlano(d);
// Revisões pelo desempenho (logic.js). Vencidas aparecem em "hoje".
const revisoes = () => {
  const revs = {};
  folhas().forEach(({ n, st }) => { if (st.proxima) (revs[st.proxima < hoje() ? hoje() : st.proxima] ||= []).push({ n, st }); });
  Object.values(revs).forEach(l => l.sort((a, b) => porPrioridade(prioridade(a.n), prioridade(b.n))));
  return revs;
};

/* ---------- questões ---------- */
const NOMES = { '#desconhecimento': 'Desconhecimento', '#esquecimento': 'Esquecimento', '#teoria': 'Teoria', '#pegadinha': 'Pegadinha', '#desatenção': 'Desatenção', '#lei_seca': 'Lei seca', '#chute_consciente': 'Chute consciente' };
const CORES = { '#desconhecimento': 'vermelho', '#esquecimento': 'azul', '#teoria': 'roxo', '#pegadinha': 'laranja', '#desatenção': 'ciano', '#lei_seca': 'verde', '#chute_consciente': 'amarelo' };
const nomeAssunto = t => t ? legivel(t).replace(/^./, c => c.toUpperCase()) : 'Sem assunto';
const formatoDe = q => !q.alternativas ? '' : q.alternativas.length === 2 ? 'ce' : 'multi';
const gabaritoDe = q => q.alternativas && q.gabarito != null ? (formatoDe(q) === 'ce' ? q.alternativas[q.gabarito] : letra(q.gabarito)) : '';
const imagensDe = q => (q.imagens || []).filter(i => /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(i.src))
  .map(i => `<img class="anexo" src="${i.src}" style="width:${+i.size || 320}px" alt="Imagem da definição">`).join('');
// banca e ano ficam separados; cartões antigos ("FGV 2017" num campo só) são lidos como FGV + 2017
const bancaDe = q => (q.banca || '').replace(/\s+(19|20)\d\d$/, '').trim();
const anoDe = q => q.ano || (q.banca || '').match(/\s((?:19|20)\d\d)$/)?.[1] || '';
const bancaAno = q => [bancaDe(q), anoDe(q)].filter(Boolean).join(' ');

// imagens dos dois formulários (novo erro e edição)
const imgs = { 'f-questao': [], 'f-editar-q': [] };
const listaImagens = id => imgs[id].map((im, i) => `<div class="miniatura">
  <img src="${im.src}" style="width:${im.size}px" alt="imagem ${i + 1}">
  <button type="button" class="tirar" data-tirar="${i}" aria-label="Remover imagem ${i + 1}">×</button>
  <label class="row">Tamanho<input type="range" min="160" max="600" step="20" value="${im.size}" data-tamanho="${i}" aria-label="Tamanho da imagem ${i + 1}"></label></div>`).join('');
const camposQuestao = (idForm, q = {}) => `<div class="linha-campos">
    <label class="largo">Assunto (vira uma tag)<input name="assunto" list="assuntos" maxlength="120" required placeholder="Ex.: Semidistribuição de Solomonoff" value="${esc(q.assunto ? legivel(q.assunto) : '')}"></label>
    <label>Banca (opcional)<input name="banca" list="bancas" maxlength="40" placeholder="Ex.: Cebraspe" value="${esc(bancaDe(q))}"></label>
    <label>Ano (opcional)<input name="ano" inputmode="numeric" maxlength="4" placeholder="Ex.: 2025" value="${esc(anoDe(q))}"></label>
    <label>ID da questão (opcional)<input name="ref" type="text" placeholder="Ex.: 3843010" value="${esc(q.ref)}"></label></div>
  <datalist id="bancas">${bancas().map(b => `<option value="${esc(b)}">`).join('')}</datalist>
  <datalist id="assuntos">${assuntos().map(t => `<option value="${esc(legivel(t))}">`).join('')}</datalist>
  <div class="aviso-repetida" role="status"></div>
  ${campoRico('comentario', 'Definição certa', 'def', q.comentario, 'Escreva a definição. Você pode colar gráficos e tabelas aqui (Ctrl+V).')}
  <div class="anexos"><label class="anexar">+ Anexar imagem<input type="file" accept="image/*" multiple class="arq-q"></label><div class="lista-anexos">${listaImagens(idForm)}</div></div>
  ${campoRico('erro', 'O que eu errei (opcional)', 'errei', q.erro, 'Ex.: confundi Lasso com Ridge')}
  <fieldset class="motivos"><legend>Motivo da revisão</legend>${MOTIVOS.map(v =>
    `<label class="motivo ${CORES[v]}"><input type="radio" name="motivo" value="${v}" ${v === q.motivo ? 'checked' : ''}><span>${NOMES[v]}</span></label>`).join('')}</fieldset>`;
/* ---------- enciclopédia ---------- */
// é comum a todos os editais: ignora o seletor do topo e tem o próprio filtro
let filtroWiki = '';
let editQ = null, anotando = null;
let artigoTag = null; // tag cujo artigo está aberto; fora isso a tela mostra os erros
const fq = { assunto: '', motivo: '', formato: '' };
let wikiNo = null;        // tópico escolhido em outra tela ("ver erros")
let wikiModo = 'lista';   // 'lista' ou 'ativa' (esconde a definição até pedir)
let wikiBusca = '';
let sessao = null;        // sessão de erros: uma questão por vez
const wf = { disc: '', banca: '', status: 'ativos' };
const reveladas = new Set(); // cartões com a definição revelada na revisão ativa
const fecharWiki = () => { wikiNo = null; sessao = null; reveladas.clear(); };
const filtrando = () => Object.values(fq).some(Boolean);
// edital em que o erro foi cadastrado; nas questões antigas, o do próprio tópico
const editaisDe = (q, n) => q.editais?.length ? q.editais : [n.edital_id];
const tagEdital = id => { const e = tudo.editais.find(x => x.id === id); return e ? '#' + e.nome.replace(/\s+/g, '_') : ''; };
const doEditalFiltrado = (q, n) => !filtroWiki || editaisDe(q, n).includes(filtroWiki);
const casa = q => (!fq.assunto || q.assunto === fq.assunto) && (!fq.motivo || q.motivo === fq.motivo)
  && (!fq.formato || formatoDe(q) === fq.formato);
const limparFiltros = () => Object.assign(fq, { assunto: '', motivo: '', formato: '' });
const doCaderno = () => tudo.nodes.filter(n => (!filtroWiki || n.edital_id === filtroWiki || (n.tags || []).includes(filtroWiki))
  && !tudo.nodes.some(f => f.parent_id === n.id) && (!filtrando() || (n.questoes || []).some(casa)));
const filtroQ = (chave, rotuloF, todos, opcoesF) => `<label>${rotuloF}<select data-fq="${chave}"><option value="">${todos}</option>${opcoesF.map(([v, t]) =>
  `<option value="${esc(v)}" ${fq[chave] === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
const filtrosWiki = () => `<details class="filtros" ${filtroWiki || filtrando() ? 'open' : ''}><summary>Filtros</summary>
  <label>Edital<select id="filtro-wiki"><option value="">Todos os editais</option>${tudo.editais.map(e =>
    `<option value="${e.id}" ${e.id === filtroWiki ? 'selected' : ''}>${esc(e.nome)}</option>`).join('')}</select></label>
  ${filtroQ('assunto', 'Assunto', 'Todos os assuntos', assuntos().map(t => [t, nomeAssunto(t)]))}
  ${filtroQ('motivo', 'Motivo do erro', 'Todos os motivos', MOTIVOS.map(m => [m, NOMES[m]]))}
  ${filtroQ('formato', 'Tipo de questão', 'Todos os tipos', [['ce', 'Certo/Errado'], ['multi', 'Múltipla escolha']])}
  <button type="button" data-wiki="limpar" ${filtroWiki || filtrando() ? '' : 'disabled'}>Limpar filtros</button></details>`;
const nomesEditais = n => [n.edital_id, ...(n.tags || [])].map(id => tudo.editais.find(e => e.id === id)?.nome).filter(Boolean)
  .map(s => s.replace(/\s+/g, '_'));
// Prioridade de revisão pelos erros e incertezas (chutes conscientes) das últimas 3 sessões
const prioridade = n => {
  const bs = tudo.baterias.filter(b => b.node_id === n.id);
  if (!bs.length) return null;
  const datas = [...new Set(bs.map(b => b.data))].sort().slice(-3);
  const ult = bs.filter(b => datas.includes(b.data));
  const total = ult.reduce((s, b) => s + b.total, 0);
  const erros = ult.reduce((s, b) => s + b.total - b.acertos + b.chutes, 0);
  const erro = erros / total;
  const incertezas = ult.reduce((s, b) => s + b.chutes, 0);
  const [nivel, ordem, cor] = erro >= .3 ? (n.peso >= 4 ? ['Crítica', 0, 'bad'] : ['Alta', 1, 'bad'])
    : erro >= .15 ? ['Média', 2, 'ac'] : ['Baixa', 3, 'ok'];
  const recentes = (n.questoes || []).filter(q => !q.datas || q.datas.some(d => d >= datas[0]));
  const comum = contarMotivos(recentes).sort((a, b) => b[1] - a[1])[0];
  return { nivel, ordem, cor, erro, erros, incertezas, total, peso: n.peso, principal: NOMES[comum?.[0]] || '—' };
};
// o mesmo selo e a mesma ordem no ROI, no Plano do dia e na Enciclopédia
const selo = n => { const p = n && prioridade(n); return p ? `<span class="selo p${p.ordem}" title="Prioridade de revisão: ${p.erros} de ${p.total} entre erros e incertezas">${p.nivel}</span>` : ''; };
const porPrioridade = (a, b) => (a?.ordem ?? 9) - (b?.ordem ?? 9) || (b ? b.peso * b.erro : 0) - (a ? a.peso * a.erro : 0);
const tabelaPrioridade = temas => {
  const lista = temas.map(n => ({ n, p: prioridade(n) })).filter(x => x.p)
    .sort((a, b) => porPrioridade(a.p, b.p));
  return `<section class="card"><h2>Prioridade de revisão</h2>
    <p class="mu">Erros + incertezas (chutes conscientes) nas últimas 3 sessões: 30% ou mais = Alta (Crítica se peso 4 ou 5) · 15% a 29% = Média · abaixo de 15% = Baixa.</p>
    ${lista.length ? `<div class="scroll"><table><tr><th>Prioridade</th><th>Tema</th><th>Erros + Incertezas</th><th>Erro mais comum</th></tr>${lista.map(({ n, p }) =>
      `<tr><td class="${p.cor}">${p.nivel}</td><td><button class="link" data-acao="ver-erros" data-id="${n.id}" title="Ver na Enciclopédia">${esc(caminho(n))}</button></td>
      <td>${p.erros - p.incertezas} + ${p.incertezas} = ${p.erros}/${p.total} (${pct(p.erro)})</td><td>${p.principal}</td></tr>`).join('')}</table></div>`
      : '<p class="mu">Registre baterias para classificar os temas.</p>'}</section>`;
};
// texto simples com "## título", "- item" e **negrito**
const formatar = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').split('\n')
  .map(l => l.startsWith('## ') ? `<h3>${l.slice(3)}</h3>` : l.startsWith('- ') ? `<li>${l.slice(2)}</li>` : l ? `<p>${l}</p>` : '').join('');
// artigo: texto livre em HTML. SECOES só serve para converter o que foi escrito no formato antigo.
const SECOES = { resumo: 'Resumo do tema', nota: 'Regras de ouro', pegadinhas: 'Pegadinhas' };
const PERMITIDAS = 'P DIV BR B STRONG I EM U S H2 H3 H4 UL OL LI IMG A TABLE TBODY THEAD TR TD TH BLOCKQUOTE SPAN SUB SUP'.split(' ');
// cores que o editor oferece; qualquer outra (ex.: preto copiado de um site) é descartada
const PALETA = [['#e8ecf3', 'Cor normal'], ['#f5c46b', 'Amarelo'], ['#7fdc9a', 'Verde'], ['#ffa3aa', 'Vermelho'], ['#93b4ff', 'Azul'], ['#c9b3ff', 'Roxo']];
const rgb = hex => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const corPermitida = el => {
  const c = (el.style?.color || el.getAttribute('color') || '').toLowerCase();
  return PALETA.slice(1).find(([hex]) => c === hex || c === rgb(hex))?.[0];
};
// mantém só as tags acima e os endereços seguros (texto colado de sites pode trazer scripts)
const limpar = html => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,template,svg,math,noscript').forEach(x => x.remove());
  // quebras do código-fonte do que foi colado viram espaço; só as de blocos <pre> são quebras de verdade
  const textos = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT), nos = [];
  while (textos.nextNode()) nos.push(textos.currentNode);
  for (const t of nos) {
    if (!t.data.includes('\n')) continue;
    if (t.parentElement.closest('pre')) t.replaceWith(...t.data.replace(/^\n+|\n+$/g, '').split('\n').flatMap((l, i) => i ? [doc.createElement('br'), l] : [l]));
    else if (!t.data.trim()) t.remove();
    else t.data = t.data.replace(/\s*\n\s*/g, ' ');
  }
  // bloco de código vira parágrafo comum, na fonte do site e com quebra automática de linha
  doc.querySelectorAll('pre').forEach(x => { const d = doc.createElement('div'); d.append(...x.childNodes); x.replaceWith(d); });
  [...doc.body.querySelectorAll('*')].reverse().forEach(el => {
    const cor = corPermitida(el);
    if (cor && (el.tagName === 'FONT' || el.tagName === 'SPAN')) {
      const span = doc.createElement('span'); span.style.color = cor; span.append(...el.childNodes);
      return el.replaceWith(span);
    }
    if (!PERMITIDAS.includes(el.tagName)) return el.replaceWith(...el.childNodes);
    const src = el.getAttribute('src') || '', href = el.getAttribute('href') || '';
    [...el.attributes].forEach(a => el.removeAttribute(a.name));
    if (cor) el.style.color = cor;
    if (el.tagName === 'IMG') /^(data:image\/(png|jpe?g|gif|webp);|https:)/i.test(src) ? el.setAttribute('src', src) : el.remove();
    if (el.tagName === 'A' && /^https?:/i.test(href)) { el.setAttribute('href', href); el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener'); }
  });
  return doc.body.innerHTML;
};
const HTML = '<!--html-->';
const corpo = n => (n.resumo || '').startsWith(HTML) ? limpar(n.resumo)
  : Object.entries(SECOES).filter(([k]) => n[k]).map(([k, v]) => (k === 'resumo' ? '' : `<h3>${v}</h3>`) + formatar(n[k])).join('');
const texto = html => new DOMParser().parseFromString(html.replace(/<\/(p|div|h\d|li)>|<br>/g, '$& '), 'text/html').body.textContent.trim();
// campos com formatação (definição e "o que errei"); o que foi salvo antes é texto puro
const rico = v => !v ? '' : v.startsWith(HTML) ? limpar(v) : esc(v).replace(/\n/g, '<br>');
const textoRico = v => !v ? '' : v.startsWith(HTML) ? texto(limpar(v)) : v;
const mdRico = v => !v ? '' : v.startsWith(HTML) ? paraMd(limpar(v)) : v;
const valorRico = el => { const h = limpar(el.innerHTML); return texto(h) ? HTML + h : ''; };
const barra = () => `<div class="row ferramentas">${[['bold', '<b>N</b>', 'Negrito (Ctrl+B)'], ['italic', '<i>I</i>', 'Itálico (Ctrl+I)'], ['insertUnorderedList', '• Lista', 'Lista']]
  .map(([c, r, t]) => `<button type="button" data-cmd="${c}" title="${t}" aria-label="${t}">${r}</button>`).join('')}
  ${PALETA.map(([hex, nome]) => `<button type="button" class="cor" data-cmd="foreColor:${hex}" title="${nome}" aria-label="${nome}"><i style="background:${hex}"></i></button>`).join('')}</div>`;
const campoRico = (nome, rotulo, classe, valor, dica = '') => `<div class="rico ${classe}"><span class="rotulo">${rotulo}</span>${barra()}
  <div class="caixa-rica" contenteditable="true" role="textbox" aria-multiline="true" aria-label="${rotulo}" data-campo="${nome}" data-dica="${dica}">${rico(valor)}</div></div>`;
const lerRicos = (form, d) => form.querySelectorAll('[data-campo]').forEach(el => d[el.dataset.campo] = valorRico(el));
// HTML → Markdown simples, para a exportação
const paraMd = html => {
  const andar = el => [...el.childNodes].map(c => {
    if (c.nodeType === 3) return c.textContent;
    const t = andar(c), tag = c.tagName;
    if (tag === 'IMG') return `\n![imagem](${c.getAttribute('src')})\n`;
    if (tag === 'BR') return '\n';
    if (/^H\d$/.test(tag)) return `\n## ${t}\n`;
    if (tag === 'LI') return `- ${t}\n`;
    if (tag === 'B' || tag === 'STRONG') return `**${t}**`;
    if (tag === 'I' || tag === 'EM') return `*${t}*`;
    if (tag === 'A') return `[${t}](${c.getAttribute('href') || ''})`;
    return ['P', 'DIV', 'UL', 'OL', 'TR', 'BLOCKQUOTE', 'PRE'].includes(tag) ? `\n${t}\n` : t;
  }).join('');
  return andar(new DOMParser().parseFromString(html, 'text/html').body).replace(/\n{3,}/g, '\n\n').trim();
};
// reduz a imagem e a devolve embutida, para ser salva junto com o texto
const reduzir = async (arquivo, max = 1400) => {
  const img = await createImageBitmap(arquivo);
  const escala = Math.min(1, max / img.width);
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * escala), height: Math.round(img.height * escala) });
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/webp', .85);
};
const inserirImagens = async arquivos => {
  const editor = $('#editor');
  for (const a of arquivos) {
    if (!a.type.startsWith('image/')) continue;
    let src; try { src = await reduzir(a); } catch { alert('Não consegui ler esta imagem.'); continue; }
    editor.focus();
    document.execCommand('insertHTML', false, `<img src="${src}"><p><br></p>`);
  }
};
const anexar = async (form, arquivos) => {
  for (const a of arquivos) {
    if (!a?.type.startsWith('image/')) continue;
    try { imgs[form.id].push({ src: await reduzir(a, 1000), size: 320 }); } catch { alert('Não consegui ler esta imagem.'); }
  }
  form.querySelector('.lista-anexos').innerHTML = listaImagens(form.id);
};
const letra = i => 'ABCDE'[i];
const linksTEC = n => {
  const codigo = n.nome.split(' ')[0];
  return [...new Set(tudo.agenda.filter(e => e.edital_id === n.edital_id).flatMap(e => e.descricao.split('\n'))
    .filter(l => l.startsWith(codigo + ' ') && l.includes('https://')).map(l => l.slice(l.indexOf('https://')).trim()))];
};
const menorData = datas => datas.filter(Boolean).sort()[0] || null;

// a mesma questão em cadernos diferentes: mesmo ID do TEC ou, sem ID, o mesmo identificador interno
const mesma = (a, b) => b.ref ? idLimpo(a.ref) === idLimpo(b.ref) : !!b.uid && a.uid === b.uid;
let cadernosEdit = []; // cadernos marcados na questão em edição
// busca digitada: todas as palavras precisam aparecer no edital ou no caminho do tema
const buscarCadernos = texto => {
  const termos = semAcento(texto).split(/\s+/).filter(Boolean);
  if (!termos.length) return '';
  const nomeE = n => tudo.editais.find(e => e.id === n.edital_id)?.nome || '';
  const primeiro = filtroWiki || tudo.nodes.find(x => x.id === cadernosEdit[0])?.edital_id || atual;
  const achados = tudo.nodes.filter(n => !tudo.nodes.some(f => f.parent_id === n.id) && !cadernosEdit.includes(n.id))
    .filter(n => { const onde = semAcento(`${nomeE(n)} ${caminho(n)}`); return termos.every(t => onde.includes(t)); })
    .sort((a, b) => (b.edital_id === primeiro) - (a.edital_id === primeiro) || caminho(a).localeCompare(caminho(b), 'pt'));
  if (!achados.length) return '<div class="mu">Nenhum tema encontrado.</div>';
  return achados.slice(0, 20).map(n => `<button type="button" data-add-caderno="${n.id}"><strong>${esc(n.nome)}</strong><span class="mu">${esc(nomeE(n))} · ${esc(raizDe(n).nome)}</span></button>`).join('')
    + (achados.length > 20 ? `<div class="mu">Mais ${achados.length - 20}. Continue digitando.</div>` : '');
};
// Enter na busca escolhe o primeiro resultado em vez de salvar a questão
document.addEventListener('input', e => {
  if (e.target.classList.contains('busca-caderno')) e.target.closest('.cadernos').querySelector('.achados').innerHTML = buscarCadernos(e.target.value);
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.classList.contains('busca-caderno')) return;
  e.preventDefault();
  e.target.closest('.cadernos').querySelector('[data-add-caderno]')?.click();
});
const seletorCadernos = () => {
  const tema = id => tudo.nodes.find(x => x.id === id);
  const livres = tudo.nodes.filter(n => !tudo.nodes.some(f => f.parent_id === n.id) && !cadernosEdit.includes(n.id))
    .sort((a, b) => caminho(a).localeCompare(caminho(b), 'pt'));
  // separado por edital: primeiro o do filtro da Enciclopédia ou, sem filtro, o do caderno da questão
  const primeiro = filtroWiki || tema(cadernosEdit[0])?.edital_id || atual;
  const grupos = [...tudo.editais].sort((a, b) => (b.id === primeiro) - (a.id === primeiro) || porNome(a, b)).flatMap(e => {
    const doE = livres.filter(n => n.edital_id === e.id);
    return [...new Set(doE.map(n => raizDe(n).nome))].map(m => ({ rotulo: `${e.nome} · ${m}`, temas: doE.filter(n => raizDe(n).nome === m) }));
  });
  return `<span class="rotulo">Cadernos em que a questão aparece</span><div class="row">
    ${cadernosEdit.map(id => `<span class="caderno-tag">${esc(tema(id).nome)}${cadernosEdit.length > 1 ? `<button type="button" data-sair-caderno="${id}" aria-label="Tirar de ${esc(tema(id).nome)}">×</button>` : ''}</span>`).join('')}
    <input type="search" class="busca-caderno" placeholder="Digite para buscar por código ou nome" aria-label="Buscar caderno" autocomplete="off">
    <div class="achados" aria-live="polite"></div>
    <select class="novo-caderno" aria-label="Adicionar a outro caderno"><option value="">+ Adicionar a outro caderno</option>
    ${grupos.map(g => `<optgroup label="${esc(g.rotulo)}">${g.temas.map(n => `<option value="${n.id}">${esc(n.nome)}</option>`).join('')}</optgroup>`).join('')}</select></div>`;
};

const formEditar = (q, i) => `<form class="questao f-q" id="f-editar-q" data-q="${i}">${camposQuestao('f-editar-q', q)}
    <div class="cadernos">${seletorCadernos()}</div>
    <div class="row"><button class="pri">Salvar alterações</button><button type="button" data-wiki="cancelar-q">Cancelar</button></div></form>`;

const filtrarErros = () => {
  const termo = semAcento(wikiBusca.trim());
  document.querySelectorAll('.erro[data-busca]').forEach(c => c.hidden = !c.dataset.busca.includes(termo));
};
const revisar = async (no, i, tipo) => {
  const q = no.questoes[i];
  const mudar = x => tipo === 'reativar' ? { ...x, dominado: false }
    : { ...x, dominado: tipo === 'dominado', revisoes: [...(x.revisoes || []), { d: hoje(), ok: tipo !== 'errei', ...(tipo === 'duvida' ? { duvida: true } : {}) }] };
  const alvos = tudo.nodes.filter(n => n.id === no.id || (n.questoes || []).some(y => mesma(y, q)));
  const antes = alvos.map(n => [n.id, n.questoes]);
  for (const n of alvos) await atualizar('nodes', n.id, { questoes: n.questoes.map((x, k) => (n.id === no.id ? k === i : mesma(x, q)) ? mudar(x) : x) });
  const depois = tipo === 'reativar' ? null : proximaQuestao(mudar(q));
  mostrarAviso(tipo === 'dominado' ? 'Marcada como dominada.' : tipo === 'reativar' ? 'Questão reativada.' : `Volta em ${br(depois)}.`,
    async () => { for (const [id, questoes] of antes) await atualizar('nodes', id, { questoes }); desenhar(); });
};
const novoErro = () => {
  const no = wikiNo && tudo.nodes.find(x => x.id === wikiNo);
  if (no && no.edital_id !== atual) { atual = no.edital_id; guardarEscolha(); }
  alvo = no ? no.id : null; tab = 'bateria'; desenhar(); $('#imp')?.scrollIntoView({ block: 'start' });
};
document.addEventListener('keydown', e => {
  if (tab !== 'caderno' || e.key.toLowerCase() !== 'n' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input,textarea,select,[contenteditable]')) return;
  e.preventDefault(); novoErro();
});

// o artigo pertence à tag do assunto: é o mesmo em qualquer caderno ou edital
const artigoDe = tag => tudo.artigos.find(x => x.tag === tag);
const paginaArtigo = tag => {
  const html = limpar((artigoDe(tag)?.texto || '').replace(HTML, ''));
  const topo = `<div class="titulo-tela"><h1>${esc(nomeAssunto(tag))}</h1><button data-wiki="voltar">← Voltar aos erros</button></div>
    <div class="mu">Artigo do assunto <span class="tag-edital">${esc(tag)}</span></div>`;
  if (editando) return `${topo}<form class="card" id="f-artigo">
    <div class="row ferramentas">${[['bold', '<b>N</b>', 'Negrito'], ['italic', '<i>I</i>', 'Itálico'], ['formatBlock:h3', 'Título', 'Título'], ['formatBlock:p', 'Texto', 'Texto normal'], ['insertUnorderedList', '• Lista', 'Lista']]
      .map(([c, r, t]) => `<button type="button" data-cmd="${c}" title="${t}">${r}</button>`).join('')}
    ${PALETA.map(([hex, nome]) => `<button type="button" class="cor" data-cmd="foreColor:${hex}" title="${nome}" aria-label="${nome}"><i style="background:${hex}"></i></button>`).join('')}
    <label class="botao">Inserir imagem<input type="file" id="arq-imagem" accept="image/*" multiple hidden></label>
    <span class="mu">Também dá para colar (Ctrl+V) ou arrastar imagens.</span></div>
    <div id="editor" class="texto" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Texto do artigo">${html || '<p><br></p>'}</div>
    <div class="row"><button class="pri">Salvar artigo</button><button type="button" data-wiki="cancelar">Cancelar</button></div></form>`;
  return `${topo}<article class="card"><div><button data-wiki="editar">Editar artigo</button></div>
    <div class="texto">${html || '<p class="mu">Artigo ainda vazio. Clique em "Editar artigo" para escrever.</p>'}</div></article>`;
};

// a questão que está em vários cadernos conta uma vez só
const unicas = nodes => {
  const lista = [];
  nodes.forEach(n => (n.questoes || []).forEach((q, i) => { if (!lista.some(x => mesma(x.q, q))) lista.push({ q, i, n }); }));
  return lista.filter(x => casa(x.q) && doEditalFiltrado(x.q, x.n));
};

const bancas = () => [...new Set(tudo.nodes.flatMap(n => (n.questoes || []).map(bancaDe)).filter(Boolean))].sort();
const chaveQ = x => `${x.n.id}:${x.i}`;
// cada questão aparece uma vez, mesmo estando em vários cadernos
const errosWiki = () => {
  const lista = [];
  tudo.nodes.filter(n => !wikiNo || n.id === wikiNo).forEach(n => (n.questoes || []).forEach((q, i) => { if (!lista.some(x => mesma(x.q, q))) lista.push({ q, i, n }); }));
  return lista.filter(x => doEditalFiltrado(x.q, x.n));
};
const passaFiltros = ({ q, n }) => casa(q) && (!wf.disc || raizDe(n).nome === wf.disc) && (!wf.banca || bancaDe(q) === wf.banca)
  && (wf.status === 'todos' || (wf.status === 'dominados') === !!q.dominado);
const ultimaVez = q => [...(q.datas || []), ...(q.revisoes || []).map(r => r.d)].sort().at(-1);
const revisadoHa = q => {
  const d = ultimaVez(q), qtd = d ? dias(d, hoje()) : null, verbo = (q.revisoes || []).length ? 'Revisado' : 'Cadastrado';
  return d == null ? 'Sem data' : qtd <= 0 ? `${verbo} hoje` : `${verbo} há ${qtd} ${qtd === 1 ? 'dia' : 'dias'}`;
};
const situacaoQ = q => { const r = (q.revisoes || []).at(-1); return q.dominado ? 'Dominado' : r && (!r.ok || r.duvida) ? 'Em revisão' : ''; };
const cabecaErro = ({ q, n }) => `<div class="row erro-topo"><strong>${esc(raizDe(n).nome)} › ${esc(nomeAssunto(q.assunto))}</strong>${linkID(q)}${q.vezes > 1 ? `<span class="mu">repetida ${q.vezes}x</span>` : ''}${bancaAno(q) ? `<span class="mu">${esc(bancaAno(q))}</span>` : ''}
  <span class="etq etq-motivo" data-m="${esc(q.motivo || '')}">${NOMES[q.motivo] || 'Sem motivo'}</span><span class="mu">${revisadoHa(q)}${situacaoQ(q) ? ' · ' + situacaoQ(q) : ''}</span></div>`;
const definicaoDe = q => `<div class="rotulo-def">Definição certa</div>${q.comentario ? `<div class="definicao">${rico(q.comentario)}</div>` : '<p class="mu">Sem definição ainda.</p>'}${imagensDe(q)}`;
const botoesRevisao = ({ q, i }) => `<div class="erro-acoes"><button class="rev-errei" data-wiki="r-errei" data-q="${i}">Errei de novo</button>
  <button class="rev-duvida" data-wiki="r-duvida" data-q="${i}">Dúvida no detalhe</button>
  ${q.dominado ? `<button data-wiki="r-reativar" data-q="${i}">Reativar</button>` : `<button class="rev-ok" data-wiki="r-dominado" data-q="${i}">Dominado</button>`}</div>`;

const erradoDe = q => q.erro ? `<div class="o-erro"><div class="rotulo-def">O que errei</div><div class="definicao">${rico(q.erro)}</div></div>` : '';
const cartaoErro = x => {
  const { q, i, n } = x, k = chaveQ(x), aqui = n.id === temaSel; // o número da questão se repete entre cadernos
  const editando_ = aqui && editQ === i, esconder = wikiModo === 'ativa' && !reveladas.has(k);
  const busca = semAcento([caminho(n), q.ref, bancaAno(q), q.assunto && legivel(q.assunto), textoRico(q.comentario), textoRico(q.erro), textoRico(artigoDe(q.assunto)?.texto)].join(' '));
  const corpo = editando_ ? formEditar(q, i)
    : esconder ? `<div><button data-wiki="revelar" data-k="${k}">Mostrar definição</button></div>`
    : `<div>${definicaoDe(q)}</div>${aqui && anotando === i ? `<form id="f-erro" data-q="${i}">${campoRico('erro', 'O que errei', 'errei', q.erro)}<button class="pri">Salvar</button></form>`
      : erradoDe(q) || `<div><button class="anotar" data-wiki="anotar" data-q="${i}">+ Anotar o que errei</button></div>`}`;
  return `<section class="erro" data-no="${n.id}" data-busca="${esc(busca)}"><div class="erro-corpo">${cabecaErro(x)}
      ${corpo}
      ${editando_ ? '' : `<div class="row"><button class="editar-erro" data-wiki="editar-q" data-q="${i}">✎ Editar</button>
        ${q.assunto ? `<button class="editar-erro" data-wiki="artigo-tag" data-g="${esc(q.assunto)}">${artigoDe(q.assunto) ? 'Artigo' : '+ Artigo'}</button>` : ''}
        <button class="editar-erro" data-wiki="apagar-q" data-q="${i}">Excluir</button></div>`}
    </div>${botoesRevisao(x)}</section>`;
};
const resumoTipos = lista => {
  const grupos = [...MOTIVOS, ''].map(m => [m, lista.filter(x => (x.q.motivo || '') === m).length]).filter(g => g[1]).sort((a, b) => b[1] - a[1]);
  const p = v => Math.round(v / lista.length * 100);
  return `<section class="resumo-tipos"><div class="mu">${lista.length} ${lista.length === 1 ? 'erro' : 'erros'} neste filtro, por tipo</div>
    <div class="barra-tipos">${grupos.map(([m, v]) => `<i class="${CORES[m] || 'cinza'}" style="width:${v / lista.length * 100}%"></i>`).join('')}</div>
    <div class="row">${grupos.map(([m, v]) => `<span class="tipo-leg ${CORES[m] || 'cinza'}">${p(v)}% ${NOMES[m] || 'Sem motivo'}</span>`).join('')}</div></section>`;
};
// com um tópico escolhido: prioridade, datas e em quais editais ele cai
const topoTopico = n => {
  const st = estado(n, tudo.baterias), prox = menorData([st.proxima, ...(n.questoes || []).map(proximaQuestao)]);
  const etiquetas = tudo.editais.map(e => { const dono = e.id === n.edital_id, on = dono || (n.tags || []).includes(e.id);
    return `<label class="tag-edital ${on ? '' : 'off'} ${dono ? '' : 'muda'}" title="${dono ? 'Edital deste tema' : on ? 'Clique para remover deste edital' : 'Clique para incluir neste edital'}"><input type="checkbox" data-tag="${e.id}" ${on ? 'checked' : ''} ${dono ? 'disabled' : ''}>${on ? '' : '+ '}${esc(tagEdital(e.id))}</label>`; }).join('');
  return `<section class="card" data-no="${n.id}"><div class="titulo-tela"><div><div class="mu">Mostrando só o tópico</div><strong>${esc(caminho(n))}</strong></div>
    <div class="row"><button data-acao="registrar" data-id="${n.id}">Registrar bateria</button><button data-wiki="todos-topicos">Ver todos os tópicos</button></div></div>
    <div class="row etiquetas">${etiquetas}<span>Último acerto: ${pct(st.atual)}</span><span>Próxima revisão: ${br(prox)}</span>${selo(n)}</div></section>`;
};
const telaSessao = () => {
  const x = errosWiki().find(e => chaveQ(e) === sessao.fila[sessao.pos]);
  if (!x) return `<div class="titulo-tela"><h1>Sessão de erros</h1></div><div class="vazio">Sessão concluída: ${sessao.feitas} de ${sessao.fila.length} revisadas.</div>
    <div><button class="pri" data-wiki="sair-sessao">Voltar ao caderno</button></div>`;
  return `<div class="titulo-tela"><div><h1>Sessão de erros</h1><div class="mu">Questão ${sessao.pos + 1} de ${sessao.fila.length}</div></div><button data-wiki="sair-sessao">Sair da sessão</button></div>
    <section class="erro" data-no="${x.n.id}"><div class="erro-corpo">${cabecaErro(x)}
      ${sessao.vista ? `<div>${definicaoDe(x.q)}</div>${erradoDe(x.q)}`
        : '<p class="mu">Tente lembrar a definição antes de ver a resposta.</p><div><button class="pri" data-wiki="mostrar-sessao">Mostrar definição</button></div>'}
    </div>${sessao.vista ? botoesRevisao(x) : '<div class="erro-acoes"><button data-wiki="pular">Pular</button></div>'}</section>`;
};
const comNota = () => doCaderno().filter(n => n.resumo || n.nota || n.pegadinhas || (n.questoes || []).length).sort((a, b) => caminho(a).localeCompare(caminho(b), 'pt'));
const exportarMd = () => baixar('enciclopedia.md', comNota().map(n => [`# ${caminho(n)}`, nomesEditais(n).map(t => '#' + t).join(' '),
  ...(n.questoes || []).map((q, i) => [`### Questão ${i + 1}${q.ref ? ` (#${idLimpo(q.ref)})` : ''}`, q.assunto, q.enunciado, NOMES[q.motivo],
    q.comentario && 'Definição certa: ' + mdRico(q.comentario), gabaritoDe(q) && 'Gabarito: ' + gabaritoDe(q), q.erro && 'O que errei: ' + mdRico(q.erro),
    ...(q.imagens || []).map(im => `![imagem](${im.src})`)].filter(Boolean).join('\n\n'))
].join('\n\n')).concat(tudo.artigos.map(a => `# Artigo ${a.tag}\n\n${mdRico(a.texto)}`)).join('\n\n'), 'text/markdown');

/* ---------- edital ---------- */
let metaAba = 'atividades', metaTipo = '', metaStatus = '';
let formAberto = false, abertos = null;
const abertosSub = new Set(); // níveis intermediários abertos na aba Edital (ex.: o estado)
const ocultos = new Set(); // exclusões que ainda podem ser desfeitas

/* ---------- o que estudar ---------- */
let visao = 'lista', escolhido = null, restante = 3000, buscaFila = '', faixa = '';
const gruposFechados = new Set(); // matérias recolhidas na Performance
const META = 80; // desempenho alvo, em %
const relogioTexto = () => restante ? `${String(restante / 60 | 0).padStart(2, '0')}:${String(restante % 60).padStart(2, '0')}` : 'Concluído!';

const telas = {
  plano() {
    const importador = `<div class="card"><label>Importar agenda (arquivo .json)<input type="file" id="arq-agenda" accept=".json"></label></div>`;
    const segundaDe = d => somaDias(d, -((new Date(d + 'T12:00').getDay() + 6) % 7));
    const seg = segundaDe(semana || hoje()), dom = somaDias(seg, 6), atual_ = seg === segundaDe(hoje());
    const daSemana = d => d >= seg && d <= dom;
    // na meta atual, o que ficou de semanas anteriores continua na lista
    const itens = [...(atual_ ? atrasadas().filter(t => t.ev.data < seg) : []), ...[0, 1, 2, 3, 4, 5, 6].flatMap(i => doPlano(somaDias(seg, i)))];
    const reforcos = Object.entries(revisoes()).filter(([d]) => daSemana(d)).sort(([a], [b]) => a.localeCompare(b)).flatMap(([d, l]) => l.map(r => ({ ...r, quando: d })));
    const situacao = t => t.feito ? 'feita' : t.ev.data < hoje() ? 'atrasada' : 'pendente';
    const tipoDe = t => t.meta.Tipo || (/^revis/i.test(t.ev.titulo) ? 'Revisão' : t.link ? 'Questões' : 'Teoria');
    const dia = d => `${new Date(d + 'T12:00').toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')} ${dm(d)}`;
    const estrelas = n => { n = Math.min(5, Math.max(0, +n || 0)); return n ? `<span class="estrelas" aria-label="${n} de 5">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>` : '—'; };
    const duracao = min => min ? `${String(min / 60 | 0).padStart(2, '0')}h ${String(min % 60).padStart(2, '0')}m` : '—';
    const nota = v => v == null || isNaN(v) ? '—' : `<span class="nota-pct ${v >= 80 ? 'boa' : 'fraca'}">${String(Math.round(v * 10) / 10).replace('.', ',')}%</span>`;
    const baterias = (no, desde) => db.baterias.filter(b => b.node_id === no.id && b.data >= desde);
    const colunas = '<tr><th></th><th>#</th><th>Atividade</th><th>Tipo</th><th>Prioridade</th><th>Tempo</th><th>Desemp.</th><th>Ações</th></tr>';
    const minutosDe = txt => { const m = String(txt || '').match(/^(?:(\d+)\s*h)?\s*(\d+)?/); return (+m[1] || 0) * 60 + (+m[2] || 0); };
    const prioridadeDe = (texto, peso) => `${texto || '—'}<div>${estrelas(peso)}</div>`;
    const registrar = no => `<button class="bat" data-acao="registrar" data-id="${no ? no.id : ''}">Registrar bateria</button>`;
    const celulas = (titulo, sub, tipo, prio, min, desempenho, acoes) => `<td class="titulo"><strong>${titulo}</strong><div class="mu">${sub}</div></td>
      <td><span class="tipo">${esc(tipo)}</span></td><td>${prio}</td><td class="quando">${min ? `${String(min / 60 | 0).padStart(2, '0')}h${String(min % 60).padStart(2, '0')}` : '—'}</td><td>${nota(desempenho)}</td><td><div class="acoes">${acoes}</div></td>`;

    const linhaItem = t => {
      const bs = t.no ? baterias(t.no, t.ev.data) : [], ult = [...bs].sort((a, b) => a.data.localeCompare(b.data)).at(-1);
      const min = bs.reduce((x, b) => x + (b.minutos || 0), 0) || minutosDe(t.meta.Tempo);
      const erros = !t.link && tipoDe(t) === 'Revisão' && /erro/i.test(`${t.meta.Ref || ''} ${t.titulo}`);
      const abrir = t.link ? `<a class="botao pri" href="${esc(t.link)}" target="_blank" rel="noopener">Caderno de questões ↗</a>`
        : erros ? `<button class="erros" data-acao="${t.no ? 'ver-erros' : 'caderno-erros'}" data-id="${t.no ? t.no.id : ''}">Caderno de erros</button>` : '';
      return { data: t.ev.data, classe: situacao(t), min, nome: t.titulo,
        marca: `<input type="checkbox" class="caixa" data-feito="${t.ev.id}" data-chave="${esc(t.chave)}" ${t.feito ? 'checked' : ''} ${t.bateria ? 'disabled title="Feito: há bateria registrada"' : ''} aria-label="Feito: ${esc(t.titulo)}">`,
        corpo: celulas(esc(t.titulo), `${esc(t.meta.Disciplina || (t.no ? raizDe(t.no).nome : '—'))}${t.meta.Ref || t.codigo ? ' · ' + esc(t.meta.Ref || t.codigo) : ''}${t.nota.replace(/https?:\/\/\S+/g, '').trim() ? `<br>${links(t.nota.replace(t.link || /$^/, '').trim())}` : ''}`,
          tipoDe(t), prioridadeDe(t.meta.Prioridade ? esc(t.meta.Prioridade) : selo(t.no), t.meta['Relevância'] || t.no?.peso), min,
          ult ? ult.acertos / ult.total * 100 : parseFloat(String(t.meta.Desempenho || '').replace(',', '.')), (abrir || '<span class="vaga"></span>') + registrar(t.no)) };
    };
    const linhaReforco = ({ n, st, quando }) => {
      const atrasado = st.proxima < hoje(), min = db.baterias.filter(b => b.node_id === n.id).reduce((x, b) => x + (b.minutos || 0), 0), { titulo, codigo } = partesNome(n);
      return { data: quando, classe: atrasado ? 'atrasada' : 'pendente', min, nome: titulo, marca: '<span class="ponto"></span>',
        corpo: celulas(esc(titulo), `${esc(raizDe(n).nome)}${codigo ? ' · ' + esc(codigo) : ''}`, 'Revisão', prioridadeDe(selo(n), n.peso), min,
          st.atual == null ? null : st.atual * 100, `<button class="erros" data-acao="ver-erros" data-id="${n.id}">Caderno de erros</button>${registrar(n)}`) };
    };
    // um quadro por dia, com a numeração seguindo pela semana inteira
    const quadros = lista => [...new Set(lista.map(l => l.data))].sort().map(d => {
      const doDia = lista.filter(l => l.data === d), min = doDia.reduce((x, l) => x + l.min, 0);
      return `<section class="bloco"><h2><span>${dia(d)}${doDia.some(l => l.classe === 'atrasada') ? ' <small class="bad">atrasada</small>' : ''}</span>
        <small>${doDia.length} ${doDia.length > 1 ? 'atividades' : 'atividade'}${min ? ` · ${min} min` : ''}</small></h2>
        <div class="scroll"><table class="meta">${colunas}${doDia.map(l => `<tr class="${l.classe}"><td>${l.marca}</td><td class="num">${l.numero}</td>${l.corpo}</tr>`).join('')}</table></div></section>`;
    }).join('');

    const tipos = [...new Set([...itens.map(tipoDe), ...(reforcos.length ? ['Revisão'] : [])])].sort();
    if (!tipos.includes(metaTipo)) metaTipo = '';
    const passa = (tipo, s) => (!metaTipo || tipo === metaTipo) && (!metaStatus || s === metaStatus);
    const ordem = (a, b) => a.data.localeCompare(b.data);
    const todas = (metaAba === 'reforcos' ? reforcos.map(linhaReforco) : itens.map(t => ({ ...linhaItem(t), tipo: tipoDe(t) }))).sort(ordem).map((l, k) => ({ ...l, numero: k + 1 }));
    const linhas = todas.filter(l => passa(l.tipo || 'Revisão', l.classe));
    const proximo = todas.find(l => l.classe !== 'feita');
    const feitas = itens.filter(t => t.feito).length;
    const primeira = db.agenda.map(e => e.data).sort()[0];
    const numero = primeira ? Math.round((Date.parse(seg) - Date.parse(segundaDe(primeira))) / 6048e5) + 1 : 0;
    const opcao = (v, rotulo, sel) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(rotulo)}</option>`;
    const aba = (v, rotulo, n) => `<button class="aba-meta ${metaAba === v ? 'on' : ''}" data-meta-aba="${v}" aria-pressed="${metaAba === v}">${rotulo} · ${n}</button>`;
    return `<div class="titulo-tela"><div><h1>${numero > 0 ? `Meta ${numero}` : 'Meta semanal'}</h1>
          <div class="mu">${dm(seg)} a ${dm(dom)}${itens.length ? ` · ${feitas} de ${itens.length} feitas` : ''}</div>
          ${itens.length ? `<div class="progresso andamento"><i style="width:${Math.round(feitas / itens.length * 100)}%"></i></div>` : ''}</div><div class="row">
        <button data-semana="${somaDias(seg, -7)}" aria-label="Semana anterior">← Semana</button>
        <button data-semana="${hoje()}">Semana atual</button><button data-semana="${somaDias(seg, 7)}" aria-label="Próxima semana">Semana →</button></div></div>
      ${proximo ? `<section class="foco"><div><div class="mu">${fim ? 'Bloco em andamento' : 'Próximo bloco de 50 min'}</div><div class="nome">${proximo.numero}. ${esc(proximo.nome)}</div></div>
        <div class="row"><span id="relogio" role="timer">${relogioTexto()}</span>
        <button class="pri" data-acao="timer">${fim ? 'Pausar' : restante > 0 && restante < 3000 ? 'Continuar' : 'Iniciar 50 min'}</button></div></section>` : ''}
      <div class="row barra-meta">${aba('atividades', 'Atividades', itens.length)}${aba('reforcos', 'Reforços', reforcos.length)}
        <select id="meta-tipo" aria-label="Tipo">${opcao('', 'Todos os tipos', metaTipo)}${tipos.map(t => opcao(t, t, metaTipo)).join('')}</select>
        <select id="meta-status" aria-label="Status">${opcao('', 'Todos os status', metaStatus)}${opcao('pendente', 'Pendentes', metaStatus)}${opcao('atrasada', 'Atrasadas', metaStatus)}${opcao('feita', 'Feitas', metaStatus)}</select></div>
      ${linhas.length ? quadros(linhas) : '<div class="vazio">Nenhuma atividade nesta meta.</div>'}
      ${formExtras()}${db.agenda.length ? '' : importador}`;
  },

  fila() {
    // empate no score: segue a ordem em que o tópico aparece na agenda
    const agenda = db.agenda.filter(e => !e.titulo.startsWith('Revisão')).sort((x, y) => x.data.localeCompare(y.data));
    const quando = n => { const c = n.nome.split(' ')[0]; return agenda.find(e => e.descricao.includes(c + ' '))?.data || '9999'; };
    const hojeNos = doPlano(hoje()).map(t => t.no?.id);
    // planejado: a atividade do tópico que vale agora. Concluído = a última até hoje está feita e a revisão não venceu
    const planejadas = agenda.flatMap(atividades);
    const plano = x => {
      const t = planejadas.filter(a => a.no?.id === x.n.id), ult = t.filter(a => a.ev.data <= hoje()).at(-1);
      const concluido = !!ult?.feito && !(x.st.proxima && x.st.proxima <= hoje());
      const a = concluido ? ult : t.find(a => a.ev.data >= hoje() && !a.feito) || t.filter(a => !a.feito).at(-1) || t.at(-1);
      return { concluido, data: a?.ev.data || null };
    };
    const sit = x => x.p.concluido ? 3 : x.st.proxima && x.st.proxima < hoje() ? 0 : x.st.proxima === hoje() || hojeNos.includes(x.n.id) ? 1 : 2;
    const f = ordenarFila(folhas().map(x => ({ ...x, q: quando(x.n), p: plano(x) })).sort((x, y) => x.q.localeCompare(y.q) || caminho(x.n).localeCompare(caminho(y.n), 'pt')))
      .sort((a, b) => (a.p.data || '9999').localeCompare(b.p.data || '9999'));
    if (!f.length) return '<h1>Performance por tópico</h1>' + vazio;
    const sel = f.find(x => x.n.id === escolhido && !x.p.concluido) || f.find(x => !x.p.concluido) || f[0];
    escolhido = sel.n.id;
    // desempenho de cada tópico em % (média das últimas sessões); sem bateria = sem dados
    const perf = x => x.st.ultima ? Math.round(x.st.recente * 100) : null;
    const faixaDe = v => v == null ? 'sem' : v < 60 ? 'baixa' : v < META ? 'media' : 'boa';
    const tempoDe = n => { const m = db.baterias.filter(b => b.node_id === n.id).reduce((t, b) => t + b.minutos, 0); return `${String(m / 60 | 0).padStart(2, '0')}h ${String(m % 60).padStart(2, '0')}m`; };
    const itensP = f.map(x => { const { codigo, titulo } = partesNome(x.n), v = perf(x);
      return { x, n: x.n, codigo, titulo, v, fx: faixaDe(v), raiz: raizDe(x.n), sit: sit(x) }; });
    const media = l => { const d = l.filter(i => i.v != null); return d.length ? Math.round(d.reduce((t, i) => t + i.v, 0) / d.length) : null; };
    const comDados = itensP.filter(i => i.v != null);
    const conta = k => itensP.filter(i => i.fx === k).length;
    const mapa = [...new Map(itensP.map(i => [i.raiz.id, i.raiz])).values()];
    const fracos = comDados.filter(i => i.v < META).sort((a, b) => b.n.peso * (META - b.v) - a.n.peso * (META - a.v)).slice(0, 3);
    const semBateria = itensP.filter(i => i.v == null).map(i => i.codigo);
    const cartaoFaixa = (k, rotulo, cor) => `<button class="cartao-faixa ${faixa === k ? 'on' : ''}" data-acao="faixa" data-id="${k}" aria-pressed="${faixa === k}">
      <strong class="${cor}">${conta(k)}</strong><span>${rotulo}</span></button>`;
    const grupos = mapa.map(r => ({ r, its: itensP.filter(i => i.raiz.id === r.id), m: media(itensP.filter(i => i.raiz.id === r.id)) }))
      .sort((a, b) => (a.m ?? 101) - (b.m ?? 101) || a.r.nome.localeCompare(b.r.nome, 'pt'));
    const corDe = fx => ({ baixa: 'c-bad', media: 'c-warn', boa: 'c-ok', sem: 'c-mu' })[fx];
    const painelLista = `
      <div class="perf-cartoes">
        <div class="cartao-faixa fixo"><strong>${media(itensP) == null ? '—' : media(itensP) + '%'}</strong><span>Média dos tópicos com dados · ${comDados.length} de ${itensP.length}</span></div>
        ${cartaoFaixa('baixa', 'Abaixo de 60%', 'c-bad')}${cartaoFaixa('media', `De 60% a ${META - 1}%`, 'c-warn')}${cartaoFaixa('boa', `${META}% ou mais`, 'c-ok')}
      </div>
      <div class="perf-topo">
        <section class="card perf-mapa"><h2>Mapa do edital</h2>
          ${grupos.map(g => `<div class="mapa-linha"><span class="mapa-nome">${esc(g.r.nome)}</span><div class="mapa-tiles">${g.its.map(i =>
            `<button class="tile ${i.fx}" data-acao="tile" data-id="${esc(i.codigo)}" title="${esc(i.codigo + ' ' + i.titulo)}: ${i.v == null ? 'sem dados' : i.v + '%'}" aria-label="${esc(i.codigo + ' ' + i.titulo)}: ${i.v == null ? 'sem dados' : i.v + '%'}"><strong>${esc(i.codigo)}</strong><span>${i.v == null ? '—' : i.v + '%'}</span></button>`).join('')}</div></div>`).join('')}
        </section>
        <section class="card perf-fracos"><div><h2>Onde melhorar primeiro</h2><div class="mu">Abaixo de ${META}%, pesando a distância da meta pelo peso</div></div>
          ${fracos.map((i, k) => `<button class="fraco" data-acao="tile" data-id="${esc(i.codigo)}"><strong class="num">${k + 1}</strong>
            <span class="fraco-txt">${esc(i.codigo)} ${esc(i.titulo)}<br><span class="mu">Faltam ${META - i.v} pontos · peso ${i.n.peso}</span></span><strong class="${corDe(i.fx)}">${i.v}%</strong></button>`).join('')
            || '<div class="mu">Nenhum tópico abaixo da meta ainda.</div>'}
          ${semBateria.length ? `<div class="mu">Ainda sem bateria: ${esc(semBateria.slice(0, 10).join(', '))}${semBateria.length > 10 ? ` e mais ${semBateria.length - 10}` : ''}</div>` : ''}
        </section>
      </div>
      <div class="row barra-busca"><input id="busca-fila" type="search" placeholder="Buscar por título ou código" aria-label="Buscar tópico" value="${esc(buscaFila)}">
        ${faixa ? '<button data-acao="faixa" data-id="">Limpar filtro</button>' : ''}</div>
      ${grupos.map(g => { const fechado = gruposFechados.has(g.r.id); return `<section class="bloco perf-grupo">
        <button class="grupo-cab" data-acao="abrir-grupo" data-id="${g.r.id}" aria-expanded="${!fechado}"><span class="mu">${fechado ? '▸' : '▾'}</span><strong>${esc(g.r.nome)}</strong>
          <span class="mu">${g.its.filter(i => i.v != null).length} de ${g.its.length} com dados</span>
          <span class="barra-perf"><i class="${corDe(faixaDe(g.m))}" style="width:${g.m || 0}%"></i></span><strong class="pct ${corDe(faixaDe(g.m))}">${g.m == null ? '—' : g.m + '%'}</strong></button>
        <div class="perf-corpo" ${fechado ? 'hidden' : ''}>
          <div class="perf-linha perf-cab mu"><span>Código</span><span>Tópico</span><span>Peso</span><span>Tempo</span><span>Desempenho</span><span></span></div>
          ${[...g.its].sort((a, b) => (a.v ?? 101) - (b.v ?? 101)).map(i => `<div class="perf-linha" data-busca="${esc(semAcento(i.codigo + ' ' + i.titulo))}" data-faixa="${i.fx}">
            <strong class="mu">${esc(i.codigo)}</strong>
            <div class="perf-tit"><b>${esc(i.titulo)}</b><span class="mu">${i.sit === 0 ? '<i class="c-bad">Atrasada</i> · ' : i.sit === 1 ? '<i class="c-info">Para hoje</i> · ' : i.sit === 3 ? '<i class="c-ok">Concluído</i> · ' : ''}${i.x.p.data ? 'Planejado ' + br(i.x.p.data) : ''}</span></div>
            <span class="estrelas" role="img" aria-label="Peso ${i.n.peso} de 5">${'★'.repeat(i.n.peso)}<span>${'☆'.repeat(5 - i.n.peso)}</span></span>
            <span>${tempoDe(i.n)}</span>
            <div class="perf-barra"><span class="barra-perf"><i class="${corDe(i.fx)}" style="width:${i.v || 0}%"></i></span><strong class="${corDe(i.fx)}">${i.v == null ? 'Sem dados' : i.v + '%'}</strong></div>
            <button data-acao="registrar" data-id="${i.n.id}">Registrar bateria</button></div>`).join('')}
        </div></section>`; }).join('')}
      <div class="rodape mu" id="rodape-fila"></div>`;
    // reforços: cadernos (temas do edital) que têm questões guardadas
    const boosts = db.nodes.map(n => ({ ...n, questoes: (n.questoes || []).filter(q => !q.dominado) })).filter(n => n.questoes.length).map(n => ({ n,
      temas: new Set(n.questoes.map(q => q.assunto || '')).size, quando: menorData(n.questoes.map(proximaQuestao)) }))
      .sort((a, b) => (a.quando || '9999').localeCompare(b.quando || '9999'));
    const cartao = ({ n, temas, quando: d }) => `<button class="reforco ${d && d < hoje() ? 'atrasado' : d === hoje() ? 'hoje' : ''}" data-acao="ver-erros" data-id="${n.id}">
      <strong>${esc(n.nome)}</strong><span class="mu">${temas} ${temas > 1 ? 'temas' : 'tema'} · ${n.questoes.length} ${n.questoes.length > 1 ? 'questões' : 'questão'}</span>
      <span class="quando">${!d ? 'Sem data' : d < hoje() ? 'Atrasado desde ' + dm(d) : d === hoje() ? 'Para hoje' : 'Em ' + br(d)}</span><span aria-hidden="true">›</span></button>`;
    return `<h1>Performance por tópico</h1>
      <section class="foco"><div><div class="mu">${fim ? 'Bloco em andamento' : 'Próximo bloco de 50 min'}</div><div class="nome">${esc(sel.n.nome)}</div></div>
        <div class="row"><span id="relogio" role="timer">${relogioTexto()}</span>
        <button class="pri" data-acao="timer">${fim ? 'Pausar' : restante > 0 && restante < 3000 ? 'Continuar' : 'Iniciar 50 min'}</button></div></section>
      <div class="subabas">${[['lista', 'Todos os tópicos'], ['reforcos', `Reforços (${boosts.length})`]].map(([k, v]) =>
        `<button data-visao="${k}" class="${visao === k ? 'on' : ''}">${v}</button>`).join('')}</div>
      ${visao === 'reforcos' ? `<p class="mu">Clique em um caderno para revisar na Enciclopédia.</p>
        ${boosts.map(cartao).join('') || '<div class="vazio">Nenhum erro cadastrado ainda.</div>'}`
      : painelLista}`;
  },

  edital() {
    abertos ||= new Set(filhos(null).slice(0, 1).map(n => n.id));
    const folhasDe = n => filhos(n.id).filter(f => !ocultos.has(f.id)).flatMap(f => filhos(f.id).length ? folhasDe(f) : [f]);
    const linhaTopico = (n, t) => {
          const st = estado(t, db.baterias), { codigo, titulo } = partesNome(t);
          const meio = caminho(t).split(' > ').slice(1, -1).join(' > ');
          const pais = niveis(t), sub = pais.map(p => p.id).join(' ');
          return `<tr ${sub ? `data-sub="${sub}" class="no-sub" style="--nivel:${pais.length}" ${pais.every(p => abertosSub.has(p.id)) ? '' : 'hidden'}` : ''} data-busca="${esc(semAcento(t.nome + ' ' + meio))}"><td class="titulo"><span class="cod">${esc(codigo)}</span><b>${esc(titulo)}</b></td>
          <td>${st.score.toFixed(1)}</td><td>${pct(st.atual)}</td><td>${br(st.proxima)}</td>
          <td><select data-peso="${t.id}" aria-label="Peso de ${esc(t.nome)}">${[1, 2, 3, 4, 5].map(i => `<option ${i === t.peso ? 'selected' : ''}>${i}</option>`).join('')}</select></td>
          <td><button class="icone x" data-excluir="${t.id}" aria-label="Excluir ${esc(t.nome)}" title="Excluir">×</button></td></tr>`;
    };
    const linhasDe = (n, itens, nivel = 0) => {
      const subs = [...new Set(itens.map(t => niveis(t)[nivel]).filter(Boolean))].sort(porNome);
      return itens.filter(t => niveis(t).length === nivel).map(t => linhaTopico(n, t)).join('') + subs.map(p => {
        const dele = itens.filter(t => niveis(t)[nivel] === p), aberto = abertosSub.has(p.id), acima = niveis(p);
        return `<tr class="sub-linha" data-cabeca="${p.id}" style="--nivel:${nivel}" ${acima.length ? `data-sub="${acima.map(x => x.id).join(' ')}"` : ''} ${acima.every(x => abertosSub.has(x.id)) ? '' : 'hidden'}><td colspan="5"><button class="sub-topo" data-abrir-sub="${p.id}" aria-expanded="${aberto}"><span class="seta">${aberto ? '▾' : '▸'}</span><span>${esc(p.nome)}</span> <span class="mu">${dele.length} ${dele.length > 1 ? 'tópicos' : 'tópico'}</span></button></td>
          <td><button class="icone x" data-excluir="${p.id}" aria-label="Excluir ${esc(p.nome)}" title="Excluir">×</button></td></tr>` + linhasDe(n, dele, nivel + 1);
      }).join('');
    };
    const grupos = filhos(null).filter(n => !ocultos.has(n.id)).map(n => {
      const itens = folhasDe(n), aberto = abertos.has(n.id);
      return `<section class="grupo" data-grupo="${n.id}"><div class="grupo-linha">
        <button class="grupo-topo" data-abrir="${n.id}" aria-expanded="${aberto}"><span class="seta">${aberto ? '▾' : '▸'}</span><span>${esc(n.nome)}</span>
        <span class="mu">${itens.length ? itens.length + ' tópicos' : ''}</span></button>
        <button class="icone x" data-excluir="${n.id}" aria-label="Excluir matéria ${esc(n.nome)}" title="Excluir matéria">×</button></div>
        <div class="scroll" ${aberto ? '' : 'hidden'}><table class="arvore">${itens.length ? '<tr><th>Tópico</th><th>Score</th><th>Último acerto</th><th>Revisão</th><th>Peso</th><th></th></tr>' : ''}
        ${linhasDe(n, itens)}</table></div></section>`;
    }).join('');
    return `<div class="titulo-tela"><h1>Edital · ${esc(nomeEdital())}</h1>
        <div class="row"><button class="perigo" data-acao="excluir-edital" ${tudo.editais.length < 2 ? 'disabled title="É o único edital: crie outro antes"' : 'title="Apagar este edital"'}>Excluir edital</button>
        <button class="pri" data-form aria-expanded="${formAberto}">${formAberto ? 'Fechar' : '+ Adicionar tópicos'}</button></div></div>
      ${formAberto ? `<form class="card destaque" id="f-edital"><b>Adicionar ao edital</b><p class="mu">Um por linha: Matéria &gt; Assunto &gt; Subtópico | peso (1 a 5)</p>
        <textarea name="texto" rows="4" required placeholder="Direito Constitucional > Direitos Fundamentais > Remédios constitucionais | 5"></textarea>
        <div class="row"><button class="pri">Adicionar</button><span class="mu" id="conferencia" role="status"></span></div></form>` : ''}
      <div class="row barra-busca"><input id="busca-edital" type="search" placeholder="Buscar por título ou código" aria-label="Buscar no edital">
        <button data-tudo>${abertos.size ? 'Recolher tudo' : 'Expandir tudo'}</button></div>
      ${grupos || '<div class="vazio">Edital vazio.</div>'}`;
  },

  bateria() {
    if (!db.nodes.length) return '<h1>Baterias</h1>' + vazio;
    const hist = [...db.baterias].sort((a, b) => b.data.localeCompare(a.data)).slice(0, 30);
    return `<h1>Baterias</h1><div class="duas">
      <form class="card" id="f-bateria"><h2>Registrar bateria</h2>
        <label>Tópico<select name="node_id" required>${opcoes()}</select></label>
        <div class="par">${campo('Data', 'data', `type="date" value="${hoje()}" max="${hoje()}" required`)}${campo('Minutos', 'minutos')}
        ${campo('Total de questões', 'total', 'type="number" min="1" required')}${campo('Acertos', 'acertos', 'type="number" min="0" required')}</div>
        ${campo('Dos acertos, quantos foram chute consciente', 'chutes')}
        <div class="aproveitamento" role="status"><span id="msg-ap">Aproveitamento</span><strong id="pct-ap">—</strong></div>
        <button class="pri">Salvar bateria</button></form>
      ${importador()}</div>
      <section class="bloco"><h2><span>Histórico</span></h2>${hist.length ? `<div class="scroll"><table><tr><th>Data</th><th>Tópico</th><th>Acertos</th><th>Chutes</th><th>Min</th><th></th></tr>
      ${hist.map(b => `<tr><td>${br(b.data)}</td><td>${esc(caminho(db.nodes.find(n => n.id === b.node_id)))}</td><td>${b.acertos}/${b.total}</td><td>${b.chutes}</td><td>${b.minutos}</td>
      <td><button class="icone x" data-acao="apagar" data-t="baterias" data-id="${b.id}" title="Excluir" aria-label="Excluir bateria">×</button></td></tr>`).join('')}</table></div>`
      : '<div class="tarefa mu">Nenhuma bateria registrada ainda.</div>'}</section>`;
  },

  roi() {
    const pts = folhas().filter(x => x.st.recente != null)
      .sort((a, b) => b.n.peso * (1 - b.st.recente) - a.n.peso * (1 - a.st.recente));
    if (!pts.length) return '<h1>ROI</h1><div class="card">Registre ao menos uma bateria para ver o gráfico.</div>';
    const X = v => 50 + v * 530, Y = p => 330 - (p - 0.5) * 60;
    const usados = {};
    const bolas = pts.map(({ n, st }, i) => {
      const k = `${Math.round(st.recente * 20)}-${n.peso}`, d = usados[k] = (usados[k] ?? -1) + 1;
      const critico = n.peso >= 4 && st.recente < 0.75;
      return `<g><title>${esc(caminho(n))}: ${pct(st.recente)}, peso ${n.peso}</title>
        <circle cx="${X(st.recente) + d * 14}" cy="${Y(n.peso)}" r="10" fill="var(--${critico ? 'bad' : 'ac'})"/>
        <text x="${X(st.recente) + d * 14}" y="${Y(n.peso) + 4}" text-anchor="middle" style="fill:var(--bg);font-size:11px">${i + 1}</text></g>`;
    }).join('');
    const erros = contarMotivos(db.nodes.flatMap(n => n.questoes || [])).map(([m, c]) => `${NOMES[m]}: <b>${c}</b>`).join(' · ')
      || '<span class="mu">Cadastre as questões erradas na tela Baterias.</span>';
    return `<h1>ROI</h1><section class="card"><h2>Matriz de gargalos</h2><p class="mu">Canto superior esquerdo = alto peso e baixo acerto (últimas 3 sessões).</p>
      <svg viewBox="0 0 600 370" role="img" aria-label="Peso por percentual de acerto">
      <rect x="50" y="30" width="${X(.75) - 50}" height="${Y(3.5) - 30}" fill="var(--bad)" opacity=".1"/>
      <path d="M50 30V330H580" fill="none" stroke="var(--ln)"/>
      <path d="M${X(.75)} 30V330M50 ${Y(3.5)}H580" stroke="var(--ln)" stroke-dasharray="4"/>
      ${[0, .25, .5, .75, 1].map(v => `<text x="${X(v)}" y="348" text-anchor="middle">${v * 100}%</text>`).join('')}
      ${[1, 2, 3, 4, 5].map(p => `<text x="35" y="${Y(p) + 4}">${p}</text>`).join('')}
      <text x="315" y="366" text-anchor="middle">% de acerto</text><text x="8" y="18">peso</text>${bolas}</svg>
      <ol>${pts.map(({ n, st }) => `<li><button class="link" data-acao="ver-erros" data-id="${n.id}" title="Ver na Enciclopédia">${esc(caminho(n))}</button> <span class="mu">peso ${n.peso} · ${pct(st.recente)}</span></li>`).join('')}</ol></section>
      ${tabelaPrioridade(db.nodes.filter(n => !db.nodes.some(f => f.parent_id === n.id)))}
      <section class="card"><h2>Motivos de erro (questões cadastradas)</h2><div>${erros}</div></section>`;
  },

  caderno() {
    if (artigoTag) return paginaArtigo(artigoTag);
    if (sessao) return telaSessao();
    const todos = errosWiki(), lista = todos.filter(passaFiltros)
      .sort((a, b) => (proximaQuestao(a.q) || '9999').localeCompare(proximaQuestao(b.q) || '9999'));
    const discs = [...new Set(todos.map(x => raizDe(x.n).nome))].sort((a, b) => a.localeCompare(b, 'pt'));
    const assuntosAqui = [...new Set(todos.filter(x => !wf.disc || raizDe(x.n).nome === wf.disc).map(x => x.q.assunto).filter(Boolean))].sort((a, b) => nomeAssunto(a).localeCompare(nomeAssunto(b), 'pt'));
    const opc = (v, t, sel) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(t)}</option>`;
    const sel = (attr, rotulo, atual_, opcoesS) => `<select ${attr} aria-label="${rotulo}">${opcoesS.map(([v, t]) => opc(v, t, atual_)).join('')}</select>`;
    const modo = (v, t) => `<button data-wiki="modo" data-modo="${v}" class="${wikiModo === v ? 'on' : ''}" aria-pressed="${wikiModo === v}">${t}</button>`;
    const topico = wikiNo && tudo.nodes.find(x => x.id === wikiNo);
    const ativos = lista.filter(x => !x.q.dominado).length;
    return `<div class="titulo-tela"><div><h1>Caderno de erros</h1><div class="mu">${todos.length} ${todos.length === 1 ? 'questão cadastrada' : 'questões cadastradas'}</div></div>
        <div class="row"><input id="busca" type="search" placeholder="Buscar" aria-label="Buscar no caderno" value="${esc(wikiBusca)}">
        <button class="pri" data-wiki="sessao" ${ativos ? '' : 'disabled'}>Iniciar sessão de erros</button></div></div>
      <div class="row filtros-erros">
        ${sel('data-wf="disc"', 'Disciplina', wf.disc, [['', 'Todas as disciplinas'], ...discs.map(d => [d, d])])}
        ${sel('data-fq="assunto"', 'Subtópico', fq.assunto, [['', 'Todos os subtópicos'], ...assuntosAqui.map(a => [a, nomeAssunto(a)])])}
        ${sel('data-wf="banca"', 'Banca', wf.banca, [['', 'Todas as bancas'], ...bancas().map(b => [b, b])])}
        ${sel('data-fq="motivo"', 'Tipo de erro', fq.motivo, [['', 'Todos os tipos'], ...MOTIVOS.map(m => [m, NOMES[m]])])}
        ${sel('data-wf="status"', 'Situação', wf.status, [['ativos', 'Ativos'], ['dominados', 'Dominados'], ['todos', 'Todos']])}
        ${sel('id="filtro-wiki"', 'Edital', filtroWiki, [['', 'Todos os editais'], ...tudo.editais.map(e => [e.id, e.nome])])}
        <div class="modos">${modo('lista', 'Lista compacta')}${modo('ativa', 'Revisão ativa')}</div></div>
      ${topico ? topoTopico(topico) : ''}
      ${lista.length ? resumoTipos(lista) + lista.map(cartaoErro).join('')
        : `<div class="vazio">${todos.length ? 'Nenhum erro com estes filtros.' : 'Nenhum erro cadastrado. Use "+ Novo erro".'}</div>`}
      <div><button class="link mu" data-acao="md">Exportar em Markdown</button></div>
      <button class="pri novo-erro" data-wiki="novo-erro">Importar erros (N)</button>`;
  },

  simulado() {
    const linhas = [...db.simulados].sort((a, b) => b.data.localeCompare(a.data)).map(s => {
      const total = s.certas + s.erradas + s.brancos;
      const ini = s.ini_total ? s.ini_acertos / s.ini_total : null, f = s.fim_total ? s.fim_acertos / s.fim_total : null;
      const dif = ini != null && f != null ? Math.round((f - ini) * 100) : null;
      return `<tr><td>${br(s.data)}</td><td>${esc(s.nome)}</td><td><b>${+(s.certas - s.erradas * s.penalidade).toFixed(2)}</b> / ${total}</td>
        <td>${(s.minutos / total).toFixed(1)} min</td><td>${pct(ini)} → ${pct(f)}
        ${dif == null ? '' : `<span class="${dif <= -10 ? 'bad' : 'ok'}">(${dif > 0 ? '+' : ''}${dif} p.p.${dif <= -10 ? ', possível fadiga' : ''})</span>`}</td>
        <td><button class="icone x" data-acao="apagar" data-t="simulados" data-id="${s.id}" aria-label="Excluir simulado">×</button></td></tr>`;
    }).join('');
    return `<h1>Simulados</h1><form class="card" id="f-simulado"><h2>Registrar simulado</h2>
      <div class="grid">${campo('Nome', 'nome', 'required')}${campo('Data', 'data', `type="date" value="${hoje()}" required`)}
      ${campo('Certas', 'certas')}${campo('Erradas', 'erradas')}${campo('Em branco', 'brancos')}
      <label>Penalidade por erro<select name="penalidade"><option value="0">Nenhuma</option><option value="1">1 erro anula 1 certa</option>
      <option value="0.5">−0,5 por erro</option><option value="0.25">−0,25 por erro</option></select></label>
      ${campo('Duração (min)', 'minutos', 'type="number" min="1" required')}
      ${campo('1ª hora: acertos', 'ini_acertos')}${campo('1ª hora: questões', 'ini_total')}
      ${campo('Última hora: acertos', 'fim_acertos')}${campo('Última hora: questões', 'fim_total')}</div>
      <button class="pri">Salvar</button></form>
      <section class="bloco"><h2><span>Resultados</span></h2><div class="scroll"><table><tr><th>Data</th><th>Simulado</th><th>Nota líquida</th><th>Por questão</th><th>1ª → última hora</th><th></th></tr>${linhas}</table></div></section>`;
  }
};

/* ---------- importar cartões de erro (JSON) ----------
   Entram só o ID, o assunto, a banca, as respostas e as anotações. Enunciado, alternativas e comentário do professor ficam de fora. */
let cartoesImp = [];
const ehFolha = n => !tudo.nodes.some(f => f.parent_id === n.id);
const idCaderno = url => String(url || '').match(/cadernos?\/(\d+)/i)?.[1] || '';
const textoDe = v => typeof v === 'string' ? v.trim() : '';
const chaveMotivo = v => chaveTag(textoDe(v));
// texto do JSON → HTML da Enciclopédia: parágrafos, **negrito**, listas com "- " e tabelas com barras (| a | b |)
const mdParaHtml = t => {
  const inline = x => esc(x).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  const celulas = l => l.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const ehSep = l => /^\|?[\s:|-]+\|?$/.test(l) && l.includes('-');
  const linhas = String(t).replace(/\r/g, '').split('\n'), out = [];
  let i = 0;
  while (i < linhas.length) {
    const l = linhas[i].trim();
    if (!l) { i++; continue; }
    if (l.startsWith('|')) {
      const bloco = [];
      while (i < linhas.length && linhas[i].trim().startsWith('|')) bloco.push(linhas[i++].trim());
      const cab = bloco.length > 1 && ehSep(bloco[1]);
      const lin = (r, tag) => `<tr>${celulas(r).map(c => `<${tag}>${inline(c)}</${tag}>`).join('')}</tr>`;
      out.push(`<table>${cab ? `<thead>${lin(bloco[0], 'th')}</thead>` : ''}<tbody>${bloco.slice(cab ? 2 : 0).filter(r => !ehSep(r)).map(r => lin(r, 'td')).join('')}</tbody></table>`);
    } else if (/^[-•]\s+/.test(l)) {
      const itens = [];
      while (i < linhas.length && /^[-•]\s+/.test(linhas[i].trim())) itens.push(linhas[i++].trim().replace(/^[-•]\s+/, ''));
      out.push(`<ul>${itens.map(x => `<li>${inline(x)}</li>`).join('')}</ul>`);
    } else { out.push(`<p>${inline(l)}</p>`); i++; }
  }
  return HTML + out.join('');
};
const textoParaRico = v => !v ? '' : v.startsWith(HTML) ? v : mdParaHtml(v);
function lerCartao(r) {
  const ref = String(r.id || r.ref || '').replace(/^q/, '').match(/^\d+$/)?.[0] || '';
  const datas = (Array.isArray(r.ds) ? r.ds : [r.d]).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
  return { ref, datas: datas.length ? datas : [hoje()], assunto: textoDe(r.ass || r.assunto), codigo: textoDe(r.codigo).toUpperCase(),
    banca: textoDe(r.banca).replace(/\s+(19|20)\d\d$/, ''), ano: textoDe(String(r.ano || '')) || textoDe(r.banca).match(/\s((?:19|20)\d\d)$/)?.[1] || '', url: textoDe(r.url),
    comentario: textoParaRico(textoDe(r.comentario)), erro: textoParaRico(textoDe(r.erro)), marcada: textoDe(r.marc), gabarito: textoDe(r.gab),
    motivo: MOTIVOS.find(m => chaveMotivo(m) === chaveMotivo(r.motivo)) || '', vezes: Math.max(1, parseInt(r.v) || 1) };
}
// tópico: questão já cadastrada > código informado > link do caderno no plano do dia > nome igual ao assunto
function topicoDoCartao(c) {
  const ja = c.ref && tudo.nodes.find(n => (n.questoes || []).some(q => idLimpo(q.ref) === c.ref));
  if (ja) return { no: ja, ja: true };
  const porCodigo = (codigo, edital) => tudo.nodes.find(n => n.edital_id === edital && n.nome.startsWith(codigo + ' '));
  if (c.codigo && porCodigo(c.codigo, atual)) return { no: porCodigo(c.codigo, atual) };
  const id = idCaderno(c.url);
  for (const ev of id ? tudo.agenda : []) {
    for (const [, codigo, link] of String(ev.descricao).matchAll(/^([A-Z]\d{2}) [^:\n]*:\s*(https?:\S+)/gm)) {
      const no = idCaderno(link) === id && porCodigo(codigo, ev.edital_id);
      if (no) return { no };
    }
  }
  const iguais = db.nodes.filter(n => ehFolha(n) && c.assunto && chaveTag(partesNome(n).titulo) === chaveTag(c.assunto));
  return { no: iguais.length === 1 ? iguais[0] : null };
}
const importador = () => `<section class="card" id="imp"><h2>Importar cartões de erro</h2>
  <p class="mu">Arquivo JSON com os erros. Você confere o tópico de cada um antes de gravar.</p>
  <div class="row"><label class="anexar">Escolher arquivo JSON<input type="file" id="arq-cartoes" accept=".json,application/json"></label></div>
  <div id="imp-previa" role="status"></div></section>`;
function previaCartoes(texto) {
  const alvo_ = $('#imp-previa');
  let dados;
  try { dados = JSON.parse(texto); } catch { alvo_.innerHTML = '<p class="bad">Não consegui ler esse JSON.</p>'; return; }
  const lista = Array.isArray(dados) ? dados : dados?.erros;
  cartoesImp = (Array.isArray(lista) ? lista : []).filter(Boolean).map(lerCartao).filter(c => c.ref || c.assunto);
  if (!cartoesImp.length) { alvo_.innerHTML = '<p class="bad">Nenhum cartão no arquivo. Ele precisa de uma lista "erros" com id ou assunto.</p>'; return; }
  const folhasImp = tudo.nodes.filter(ehFolha).sort((a, b) => caminho(a).localeCompare(caminho(b), 'pt'));
  const opcoesImp = marcado => `<option value="">Escolha o tópico…</option>${tudo.editais.map(e => `<optgroup label="${esc(e.nome)}">${folhasImp.filter(n => n.edital_id === e.id)
    .map(n => `<option value="${n.id}" ${n.id === marcado ? 'selected' : ''}>${esc(caminho(n))}</option>`).join('')}</optgroup>`).join('')}<option value="pular">Não importar</option>`;
  alvo_.innerHTML = cartoesImp.map((c, i) => { const { no, ja } = topicoDoCartao(c);
    return `<div class="linha-imp"><div><strong>${c.ref ? '#' + c.ref + ' · ' : ''}${esc(c.assunto || 'Sem assunto')}</strong>
      <div class="mu">${esc([[c.banca, c.ano].filter(Boolean).join(' '), c.motivo ? NOMES[c.motivo] : 'sem motivo', c.comentario ? 'com definição' : 'sem definição', c.erro ? 'com "o que errei"' : '', ja ? 'já cadastrada: só completa' : ''].filter(Boolean).join(' · '))}</div></div>
      <select data-cartao="${i}" aria-label="Tópico do cartão ${i + 1}">${opcoesImp(no?.id)}</select></div>`; }).join('')
    + `<div class="row"><button type="button" class="pri" data-acao="importar-cartoes">Importar ${cartoesImp.length} ${cartoesImp.length === 1 ? 'cartão' : 'cartões'}</button></div>`;
}
async function importarCartoes() {
  const escolhas = cartoesImp.map((c, i) => $(`[data-cartao="${i}"]`).value);
  if (escolhas.some(v => !v)) return alert('Escolha o tópico de todos os cartões (ou "Não importar").');
  let novos = 0, completados = 0;
  const resumo = [];
  for (const [i, c] of cartoesImp.entries()) {
    const rotulo = `<strong>${c.ref ? '#' + c.ref + ' · ' : ''}${esc(c.assunto || 'Sem assunto')}</strong>`;
    if (escolhas[i] === 'pular') { resumo.push(`${rotulo}<div class="mu">Não importado</div>`); continue; }
    const mesmaRef = q => c.ref ? idLimpo(q.ref) === c.ref : chaveTag(q.assunto || '') === chaveTag(c.assunto) && q.comentario === c.comentario;
    const donos = tudo.nodes.filter(n => (n.questoes || []).some(mesmaRef));
    const resposta = { ...(c.marcada && { respMarcada: c.marcada }), ...(c.gabarito && { respGabarito: c.gabarito }) };
    // completa o que está vazio; o que você já escreveu não muda
    const completar = q => { const datas = [...new Set([...(q.datas || []), ...c.datas])].sort();
      return { ...resposta, ...q, datas, vezes: Math.max(q.vezes || 1, c.vezes), banca: q.banca || c.banca, ano: anoDe(q) || c.ano, comentario: q.comentario || c.comentario,
        erro: q.erro || c.erro, motivo: q.motivo || c.motivo, dominado: datas.length > (q.datas || []).length ? false : q.dominado }; };
    if (donos.length) {
      for (const n of donos) await atualizar('nodes', n.id, { questoes: n.questoes.map(q => mesmaRef(q) ? completar(q) : q) });
      completados++;
      resumo.push(`${rotulo}<div class="mu">Já cadastrado em ${esc(caminho(donos[0]))}: campos vazios completados</div>`);
    } else {
      const no = tudo.nodes.find(n => n.id === escolhas[i]);
      const q = { ...resposta, assunto: padronizar(c.assunto || partesNome(no).titulo), ref: c.ref, uid: crypto.randomUUID(), banca: c.banca, ano: c.ano, comentario: c.comentario,
        erro: c.erro, motivo: c.motivo, imagens: [], datas: c.datas, vezes: c.vezes, editais: [no.edital_id] };
      await atualizar('nodes', no.id, { questoes: [...(no.questoes || []), q] });
      novos++;
      resumo.push(`${rotulo}<div class="mu">Novo em ${esc(caminho(no))}${c.motivo ? ' · ' + NOMES[c.motivo] : ''}</div>`);
    }
  }
  cartoesImp = [];
  $('#arq-cartoes').value = '';
  $('#imp-previa').innerHTML = `<p class="ok">${novos} novo(s) e ${completados} já cadastrado(s) completado(s).</p>
    ${resumo.map(r => `<div class="linha-imp"><div>${r}</div></div>`).join('')}<button type="button" class="link" data-acao="caderno-erros">Ver na Enciclopédia</button>`;
}
document.addEventListener('change', async e => {
  if (e.target.id === 'arq-cartoes' && e.target.files[0]) previaCartoes(await e.target.files[0].text());
});

/* ---------- fórmulas (KaTeX) ----------
   Escreva $x^2$ ou \(x^2\) na linha; $$...$$ ou \[...\] em bloco. "R$ 10" e "US$ 5" não contam como fórmula.
   Nas tabelas use \mid ou \lvert x \rvert em vez de | (a barra separa colunas). */
const FORMULA = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\w\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?![\w$])/g;
function matematica(raiz) {
  if (!window.katex || !raiz) return;
  const andar = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT, { acceptNode: n =>
    (n.data.includes('$') || n.data.includes('\\')) && !n.parentElement.closest('[contenteditable],textarea,input,script,style,.katex') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
  const nos = [];
  while (andar.nextNode()) nos.push(andar.currentNode);
  for (const no of nos) {
    FORMULA.lastIndex = 0;
    if (!FORMULA.test(no.data)) continue;
    FORMULA.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let fim = 0, m;
    while ((m = FORMULA.exec(no.data))) {
      const bloco = m[1] ?? m[2], tex = bloco ?? m[3] ?? m[4];
      frag.append(no.data.slice(fim, m.index));
      const el = document.createElement('span');
      try { el.innerHTML = katex.renderToString(tex, { displayMode: bloco != null, throwOnError: false, trust: false }); }
      catch { el.textContent = m[0]; }
      frag.append(el);
      fim = m.index + m[0].length;
    }
    frag.append(no.data.slice(fim));
    no.replaceWith(frag);
  }
}
{
  const app = document.getElementById('app');
  let agendado = false;
  const obs = new MutationObserver(() => {
    if (agendado) return;
    agendado = true;
    requestAnimationFrame(() => { agendado = false; obs.disconnect(); matematica(app); obs.observe(app, { childList: true, subtree: true }); });
  });
  obs.observe(app, { childList: true, subtree: true });
  window.addEventListener('load', () => matematica(app)); // o KaTeX carrega depois do app
}

/* ---------- desenho ---------- */
function filtrarFila() {
  const linhas = [...document.querySelectorAll('.perf-linha[data-busca]')];
  if (!$('#rodape-fila')) return;
  const t = semAcento(buscaFila.trim());
  linhas.forEach(l => l.hidden = !(l.dataset.busca.includes(t) && (!faixa || l.dataset.faixa === faixa)));
  document.querySelectorAll('.perf-grupo').forEach(g => g.hidden = !g.querySelector('.perf-linha[data-busca]:not([hidden])'));
  const n = linhas.filter(l => !l.hidden).length;
  $('#rodape-fila').textContent = n ? `Mostrando ${n} de ${linhas.length} tópicos` : 'Nenhum tópico encontrado.';
}
let aviso = null; // { texto, desfazer }
function mostrarAviso(texto, desfazer) {
  aviso = { texto, desfazer };
  $('#toast').innerHTML = `<span>${esc(texto)}</span><button data-desfazer>Desfazer</button>`;
  $('#toast').hidden = false;
}
const tirarAviso = () => { aviso = null; $('#toast').hidden = true; };

function desenhar() {
  $('#edital').innerHTML = `<label class="row">Edital <select id="sel-edital">${tudo.editais.map(e =>
    `<option value="${e.id}" ${e.id === atual ? 'selected' : ''}>${esc(e.nome)}</option>`).join('')}
    <option value="novo">+ Novo edital…</option></select></label>`;
  $('#nav').innerHTML = Object.entries(TABS).map(([k, v]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}" ${k === tab ? 'aria-current="page"' : ''}>${v}</button>`).join('');
  $('#app').innerHTML = telas[tab]();
  $('#edital').hidden = tab === 'caderno';
  filtrarFila();
  filtrarErros();
}

/* ---------- ações ---------- */
function relogio() {
  if (!fim) return;
  restante = Math.max(0, Math.round((fim - Date.now()) / 1000));
  if (!restante) { fim = 0; clearInterval(timer); if (tab === 'fila' || tab === 'plano') desenhar(); return; }
  const el = $('#relogio');
  if (el) el.textContent = relogioTexto();
}
const pararRelogio = () => { fim = 0; clearInterval(timer); };
function baixar(nome, texto, tipo) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([texto], { type: tipo }));
  a.download = nome; a.click(); URL.revokeObjectURL(a.href);
}
const irPara = () => { artigoTag = null; editQ = anotando = null; editando = false; };

document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const { tab: t, acao, id, ver, semana: sem, nota, escolher, visao: v, abrir, excluir } = b.dataset;
  if (nota) { wikiNo = temaSel = nota; sessao = null; irPara(); desenhar(); scrollTo(0, 0); }
  if (b.dataset.metaAba) { metaAba = b.dataset.metaAba; desenhar(); }
  if (ver) { diaSel = ver; desenhar(); }
  if (sem) { semana = diaSel = sem; desenhar(); }
  if (t === 'caderno') fecharWiki();
  if (t) { tab = t; imgs['f-questao'] = []; irPara(); desenhar(); }
  if (acao === 'ver-erros') { fecharWiki(); wikiNo = temaSel = id; filtroWiki = ''; limparFiltros(); irPara(); tab = 'caderno'; desenhar(); scrollTo(0, 0); }
  if (acao === 'caderno-erros') { fecharWiki(); temaSel = null; filtroWiki = ''; limparFiltros(); irPara(); tab = 'caderno'; desenhar(); scrollTo(0, 0); }
  if (acao === 'faixa') { faixa = faixa === id ? '' : id; desenhar(); }
  if (acao === 'tile') { buscaFila = id; faixa = ''; desenhar(); scrollTo(0, 0); $('#busca-fila')?.focus(); }
  if (acao === 'abrir-grupo') { gruposFechados.has(id) ? gruposFechados.delete(id) : gruposFechados.add(id); desenhar(); }
  if (acao === 'registrar') {
    const no = tudo.nodes.find(x => x.id === id); // pela enciclopédia o tema pode ser de outro edital
    if (no && no.edital_id !== atual) { atual = no.edital_id; guardarEscolha(); }
    alvo = id; tab = 'bateria'; desenhar(); scrollTo(0, 0);
  }
  if (escolher) { if (escolher !== escolhido) { pararRelogio(); restante = 3000; escolhido = escolher; } desenhar(); }
  if (v) { visao = v; desenhar(); }
  if (acao === 'timer') {
    if (fim) { relogio(); pararRelogio(); }
    else { if (!restante) restante = 3000; fim = Date.now() + restante * 1000; clearInterval(timer); timer = setInterval(relogio, 500); }
    desenhar();
  }
  if ('form' in b.dataset) { formAberto = !formAberto; desenhar(); }
  if ('tudo' in b.dataset) {
    const abrirTudo = !abertos.size;
    abertos = new Set(abrirTudo ? filhos(null).map(n => n.id) : []);
    abertosSub.clear(); if (abrirTudo) db.nodes.filter(n => n.parent_id && db.nodes.some(f => f.parent_id === n.id)).forEach(n => abertosSub.add(n.id));
    desenhar();
  }
  if (b.dataset.abrirSub) { const id = b.dataset.abrirSub; abertosSub.has(id) ? abertosSub.delete(id) : abertosSub.add(id); desenhar(); }
  if (abrir) { abertos.has(abrir) ? abertos.delete(abrir) : abertos.add(abrir); desenhar(); }
  if (excluir) {
    // some da tela na hora; só é apagado do banco depois do prazo para desfazer
    const no = tudo.nodes.find(x => x.id === excluir);
    ocultos.add(excluir); desenhar();
    const prazo = setTimeout(async () => { await apagar('nodes', excluir); ocultos.delete(excluir); if (aviso?.id === excluir) tirarAviso(); desenhar(); }, 8000);
    mostrarAviso(`"${no.nome}" excluído, com as baterias e anotações.`, () => { clearTimeout(prazo); ocultos.delete(excluir); desenhar(); });
    aviso.id = excluir;
  }
  if ('desfazer' in b.dataset && aviso) { const f = aviso.desfazer; tirarAviso(); await f(); }
  if (b.dataset.addCaderno) { cadernosEdit.push(b.dataset.addCaderno); b.closest('.cadernos').innerHTML = seletorCadernos(); }
  if (b.dataset.sairCaderno) { cadernosEdit = cadernosEdit.filter(x => x !== b.dataset.sairCaderno); b.closest('.cadernos').innerHTML = seletorCadernos(); }
  if (b.dataset.tirar != null) {
    const form = b.closest('form'); imgs[form.id].splice(+b.dataset.tirar, 1);
    form.querySelector('.lista-anexos').innerHTML = listaImagens(form.id);
  }
  if (acao === 'apagar' && confirm('Apagar este registro?')) { await apagar(b.dataset.t, id); desenhar(); }
  if (acao === 'md') exportarMd();
  if (acao === 'importar-cartoes') { b.disabled = true; await importarCartoes(); b.disabled = false; }
  if (acao === 'excluir-edital') await excluirEdital();
  if (acao === 'sair') { await sb.auth.signOut(); location.reload(); }
});
document.addEventListener('change', async e => {
  const el = e.target;
  if (el.dataset.peso) { await atualizar('nodes', el.dataset.peso, { peso: +el.value }); desenhar(); }
  if (el.id === 'filtro-wiki') { filtroWiki = el.value; temaSel = null; irPara(); desenhar(); }
  if (el.dataset.wf) { wf[el.dataset.wf] = el.value; if (el.dataset.wf === 'disc') fq.assunto = ''; irPara(); desenhar(); }
  if (el.dataset.fq) {
    fq[el.dataset.fq] = el.value; temaSel = null; irPara();
    desenhar();
  }
  if (el.dataset.tag) {
    const tags = tudo.nodes.find(x => x.id === temaSel).tags || [], id = el.dataset.tag;
    await atualizar('nodes', temaSel, { tags: el.checked ? [...tags, id] : tags.filter(t => t !== id) });
    if (!editando) desenhar();
  }
  if (el.dataset.feito) {
    const ev = tudo.agenda.find(x => x.id === el.dataset.feito), todas = atividades(ev);
    if (el.checked) marcadasAgora.add(ev.id + el.dataset.chave);
    const feitos = todas.filter(t => t.chave === el.dataset.chave ? el.checked : t.manual).map(t => t.chave);
    await atualizar('agenda', ev.id, { feitos, feito: feitos.length === todas.length });
    desenhar();
  }
  if (el.id === 'meta-tipo') { metaTipo = el.value; desenhar(); }
  if (el.id === 'meta-status') { metaStatus = el.value; desenhar(); }
  if (el.id === 'sel-dia' && el.value) { semana = diaSel = el.value; desenhar(); }
  if (el.id === 'arq-agenda') {
    try { await importarAgenda(JSON.parse(await el.files[0].text())); desenhar(); }
    catch (err) { alert('Não foi possível importar: ' + err.message); }
  }
  if (el.id === 'sel-edital') {
    if (el.value === 'novo') {
      const nome = prompt('Nome do novo edital (ex.: SEFAZ BA)')?.trim();
      if (nome) atual = (await inserir('editais', { nome })).id;
    } else atual = el.value;
    guardarEscolha(); diaSel = semana = alvo = temaSel = escolhido = abertos = null; irPara(); pararRelogio(); restante = 3000; desenhar();
  }
  if (el.classList.contains('novo-caderno') && el.value) { cadernosEdit.push(el.value); el.closest('.cadernos').innerHTML = seletorCadernos(); }
  if (el.classList.contains('arq-q')) { await anexar(el.closest('form'), [...el.files]); el.value = ''; }
  if (el.id === 'arq-imagem') { await inserirImagens([...el.files]); el.value = ''; }
  if (el.name === 'node_id' && el.closest('#f-bateria')) alvo = el.value;
  // ID já cadastrado: puxa o que já foi escrito. O tema escolhido não muda, porque a questão pode cair em vários
  if (el.name === 'ref' && el.closest('#f-questao')) {
    const form = el.form, achadas = repetida(idLimpo(el.value)), caixa = form.querySelector('.aviso-repetida');
    if (!idLimpo(el.value) || !achadas?.length) { caixa.innerHTML = ''; return; }
    const { q } = achadas.find(x => x.n.id === form.elements.node_id.value) || achadas[0];
    form.elements.assunto.value = q.assunto ? legivel(q.assunto) : '';
    form.querySelector('[data-campo=comentario]').innerHTML = rico(q.comentario);
    form.querySelector('[data-campo=erro]').innerHTML = rico(q.erro);
    imgs['f-questao'] = (q.imagens || []).map(i => ({ ...i }));
    form.querySelector('.lista-anexos').innerHTML = listaImagens('f-questao');
    caixa.innerHTML = `<p>A questão <b>#${esc(idLimpo(el.value))}</b> já está em <b>${esc(achadas.map(x => x.n.nome).join(', '))}</b>. Ao guardar, ela fica no tópico escolhido acima, sem duplicar no mesmo tópico.</p>`;
  }
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, d = Object.fromEntries(new FormData(form));
  lerRicos(form, d);
  const botao = form.querySelector('button.pri'); botao.disabled = true;
  try {
    if (form.id === 'f-login') {
      const { error } = await sb.auth.signInWithPassword(d);
      if (error) return alert('Não foi possível entrar: ' + error.message);
      return await iniciar();
    }
    if (form.id === 'f-edital') await importar(d.texto);
    if (form.id === 'f-extras') {
      const { eventos, erros } = lerAtividades(d.linhas);
      if (erros.length) return alert('Nada foi importado.\n' + erros.join('\n'));
      if (!eventos.length) return alert('Escreva ao menos uma atividade.');
      const antes = tudo.agenda.length;
      await importarAgenda(eventos);
      semana = diaSel = eventos[0].data;
      alert(`${tudo.agenda.length - antes} atividade(s) importada(s).`);
    }
    if (form.id === 'f-artigo') {
      const html = limpar($('#editor').innerHTML);
      const semNada = !texto(html) && !html.includes('<img');
      const dados = { texto: semNada ? '' : HTML + html }, ja = artigoDe(artigoTag);
      if (semNada) { if (ja) await apagar('artigos', ja.id); }
      else if (ja) await atualizar('artigos', ja.id, dados);
      else await inserir('artigos', { tag: artigoTag, ...dados });
      editando = false;
    }
    if (form.id === 'f-questao') {
      const assunto = padronizar(d.assunto);
      if (!assunto) return alert('Escreva o assunto.');
      const no = tudo.nodes.find(x => x.id === d.node_id);
      const ref = idLimpo(d.ref), lista = [...(no.questoes || [])];
      const pos = ref ? lista.findIndex(q => idLimpo(q.ref) === ref) : -1, antes = lista[pos];
      const questao = { ...antes, assunto, ref, banca: d.banca?.trim() || (antes && bancaDe(antes)) || '', ano: d.ano?.trim() || (antes && anoDe(antes)) || '', dominado: false, motivo: d.motivo || antes?.motivo || '', comentario: d.comentario || antes?.comentario || '',
        erro: d.erro || antes?.erro || '', imagens: imgs['f-questao'].length ? imgs['f-questao'] : antes?.imagens || [] };
      // data de cada vez que o erro foi cadastrado (questões antigas não têm)
      questao.datas = [...(antes?.datas || []), hoje()];
      questao.editais = [...new Set([...(antes ? editaisDe(antes, no) : []), atual])];
      if (antes) { questao.vezes = (antes.vezes || 1) + 1; lista[pos] = questao; } else lista.push(questao);
      await atualizar('nodes', no.id, { questoes: lista });
      // sem redesenhar a tela: não apaga o que estiver preenchido na bateria
      form.reset(); form.elements.node_id.value = no.id;
      form.querySelectorAll('[data-campo]').forEach(el => el.innerHTML = '');
      imgs['f-questao'] = []; form.querySelector('.lista-anexos').innerHTML = ''; form.querySelector('.aviso-repetida').innerHTML = '';
      $('#assuntos').innerHTML = assuntos().map(t => `<option value="${esc(legivel(t))}">`).join('');
      $('#aviso-erro').innerHTML = `<span class="ok">${antes ? `Questão repetida (${questao.vezes}ª vez), atualizada` : 'Questão guardada'} em ${esc(no.nome)}.</span>
        <button type="button" class="link" data-acao="ver-erros" data-id="${no.id}">Ver na Enciclopédia</button>`;
      return;
    }
    if (form.id === 'f-editar-q') {
      const no = tudo.nodes.find(x => x.id === temaSel), pos = +form.dataset.q, antes = no.questoes[pos];
      // mesma tag com outra grafia: vale a correção digitada
      const assunto = antes.assunto && chaveTag(d.assunto) === chaveTag(antes.assunto) ? tagDe(d.assunto) : padronizar(d.assunto);
      if (!assunto) return alert('Escreva o assunto.');
      const comum = { assunto, banca: (d.banca || '').trim(), ano: (d.ano || '').trim(), ref: idLimpo(d.ref), comentario: d.comentario, erro: d.erro, imagens: imgs['f-editar-q'] };
      if ('enunciado' in d) comum.enunciado = d.enunciado;
      if (!comum.ref) comum.uid = antes.uid || crypto.randomUUID(); // liga as cópias de uma questão sem ID
      comum.editais = [...new Set([...editaisDe(antes, no), ...tudo.nodes.filter(n => cadernosEdit.includes(n.id) && n.id !== no.id).map(n => n.edital_id)])];
      const editada = { ...antes, ...comum, motivo: d.motivo || '' };
      // a questão fica nos cadernos marcados; o conteúdo é o mesmo em todos, o motivo continua o de cada um
      for (const n of tudo.nodes.filter(x => x.id !== no.id)) {
        const lista = n.questoes || [], dentro = cadernosEdit.includes(n.id);
        const achou = y => mesma(y, antes) || mesma(y, comum);
        if (dentro) await atualizar('nodes', n.id, { questoes: lista.some(achou) ? lista.map(y => achou(y) ? { ...y, ...comum } : y) : [...lista, editada] });
        else if (lista.some(y => mesma(y, antes))) await atualizar('nodes', n.id, { questoes: lista.filter(y => !mesma(y, antes)) });
      }
      await atualizar('nodes', no.id, { questoes: cadernosEdit.includes(no.id)
        ? no.questoes.map((q, i) => i === pos ? editada : q) : no.questoes.filter((_, i) => i !== pos) });
      const velho = artigoDe(antes.assunto);
      if (velho && assunto !== antes.assunto && !artigoDe(assunto) && !tudo.nodes.some(n => (n.questoes || []).some(q => q.assunto === antes.assunto)))
        await atualizar('artigos', velho.id, { tag: assunto });
      editQ = null;
    }
    if (form.id === 'f-erro') {
      const no = tudo.nodes.find(x => x.id === temaSel);
      await atualizar('nodes', no.id, { questoes: no.questoes.map((q, i) => i === +form.dataset.q ? { ...q, erro: d.erro } : q) });
      anotando = null;
    }
    if (form.id === 'f-bateria') {
      for (const k of ['total', 'acertos', 'chutes', 'minutos']) d[k] = +d[k];
      if (d.acertos > d.total) return alert('Acertos maior que o total.');
      if (d.chutes > d.acertos) return alert('Chutes maior que os acertos.');
      await inserir('baterias', d);
      // teve erro ou chute consciente: continua aqui para cadastrar as questões para revisão
      if (d.acertos < d.total || d.chutes) {
        alvo = d.node_id; desenhar();
        return $('#imp')?.scrollIntoView({ block: 'start' });
      }
      alvo = null; tab = 'fila';
    }
    if (form.id === 'f-simulado') {
      for (const k in d) if (k !== 'nome' && k !== 'data') d[k] = +d[k];
      if (!(d.certas + d.erradas + d.brancos)) return alert('Informe a quantidade de questões.');
      if (d.ini_acertos > d.ini_total || d.fim_acertos > d.fim_total) return alert('Acertos da hora maior que as questões.');
      await inserir('simulados', d);
    }
    desenhar();
  } finally { botao.disabled = false; }
});

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-wiki]'); if (!b) return;
  const { wiki, q } = b.dataset;
  if (b.closest('[data-no]')) temaSel = b.closest('[data-no]').dataset.no;
  const no = tudo.nodes.find(x => x.id === temaSel), i = +q;
  if (wiki === 'limpar') { filtroWiki = ''; limparFiltros(); irPara(); }
  if (wiki === 'artigo-tag') { irPara(); artigoTag = b.dataset.g; scrollTo(0, 0); }
  if (wiki === 'voltar') irPara();
  if (wiki === 'editar-q') { editQ = i; anotando = null; imgs['f-editar-q'] = (no.questoes[i].imagens || []).map(x => ({ ...x }));
    cadernosEdit = [no.id, ...tudo.nodes.filter(n => n.id !== no.id && (n.questoes || []).some(y => mesma(y, no.questoes[i]))).map(n => n.id)];
  }
  if (wiki === 'cancelar-q') editQ = null;
  if (wiki === 'anotar') anotando = i;
  if (wiki === 'motivo') fq.motivo = b.dataset.m;
  if (wiki === 'revelar') reveladas.add(b.dataset.k);
  if (wiki === 'modo') { wikiModo = b.dataset.modo; reveladas.clear(); }
  if (wiki === 'todos-topicos') wikiNo = null;
  if (wiki === 'novo-erro') return novoErro();
  if (wiki === 'sessao') sessao = { pos: 0, feitas: 0, vista: false, fila: errosWiki().filter(passaFiltros).filter(x => !x.q.dominado)
    .sort((a, b) => (proximaQuestao(a.q) || '9999').localeCompare(proximaQuestao(b.q) || '9999')).map(chaveQ) };
  if (wiki === 'sair-sessao') sessao = null;
  if (wiki === 'mostrar-sessao') sessao.vista = true;
  if (wiki === 'pular') { sessao.pos++; sessao.vista = false; }
  if (wiki.startsWith('r-')) { b.disabled = true; await revisar(no, i, wiki.slice(2)); if (sessao) { sessao.pos++; sessao.feitas++; sessao.vista = false; } }
  if (wiki === 'editar') editando = true;
  if (wiki === 'cancelar') editando = false;
  if (wiki === 'apagar-q') {
    editQ = anotando = null;
    const antes = no.questoes;
    await atualizar('nodes', no.id, { questoes: antes.filter((_, k) => k !== i) });
    mostrarAviso('Questão excluída.', async () => { await atualizar('nodes', no.id, { questoes: antes }); desenhar(); });
  }
  desenhar();
});

document.addEventListener('input', e => {
  const el = e.target;
  if (el.id === 'busca') { wikiBusca = el.value; filtrarErros(); }
  if (el.id === 'busca-fila') { buscaFila = el.value; filtrarFila(); }
  if (el.id === 'busca-edital') {
    const termo = semAcento(el.value.trim());
    document.querySelectorAll('[data-grupo]').forEach(g => {
      let achou = false;
      const fechado = l => !!l.dataset.sub && !l.dataset.sub.split(' ').every(id => abertosSub.has(id));
      g.querySelectorAll('tr[data-busca]').forEach(l => { const casou = l.dataset.busca.includes(termo); achou ||= casou; l.hidden = termo ? !casou : fechado(l); });
      g.querySelectorAll('tr[data-cabeca]').forEach(c => c.hidden = termo
        ? ![...g.querySelectorAll(`tr[data-busca][data-sub~="${c.dataset.cabeca}"]`)].some(l => !l.hidden) : fechado(c));
      g.hidden = !!termo && !achou;
      g.querySelector('.scroll').hidden = termo ? !achou : !abertos.has(g.dataset.grupo);
    });
  }
  if (el.form?.id === 'f-edital') {
    const linhas = el.value.split('\n').filter(l => l.trim());
    const boas = linhas.filter(l => /^[^>|]+(>[^>|]+){0,3}(\|\s*[1-5]\s*)?$/.test(l)).length;
    $('#conferencia').textContent = linhas.length ? `${boas} de ${linhas.length} linhas no formato correto` : '';
  }
  if (el.form?.id === 'f-bateria') {
    const f = el.form.elements, t = +f.total.value, h = +f.acertos.value, g = +f.chutes.value;
    const erro = f.total.value && h > t ? 'Acertos não podem passar do total.' : f.acertos.value && g > h ? 'Chutes não podem passar dos acertos.' : '';
    $('#msg-ap').textContent = erro || 'Aproveitamento';
    $('#msg-ap').className = erro ? 'bad' : '';
    $('#pct-ap').textContent = !erro && t && f.acertos.value ? pct(h / t) : '—';
  }
  if (el.dataset.tamanho != null) {
    const form = el.closest('form'), im = imgs[form.id][+el.dataset.tamanho];
    im.size = +el.value; el.closest('.miniatura').querySelector('img').style.width = im.size + 'px';
  }
});

document.addEventListener('mousedown', e => { if (e.target.closest('[data-cmd]')) e.preventDefault(); }); // mantém a seleção
document.addEventListener('click', e => {
  const b = e.target.closest('[data-cmd]'); if (!b) return;
  const [cmd, valor] = b.dataset.cmd.split(':');
  b.closest('.rico, form').querySelector('[contenteditable]').focus(); document.execCommand(cmd, false, valor);
});
// colar nos campos formatados: texto limpo; imagem vira anexo da questão
document.addEventListener('paste', e => {
  const caixa = (e.target.closest ? e.target : e.target.parentElement)?.closest('.caixa-rica'); if (!caixa) return;
  const dados = e.clipboardData, html = dados.getData('text/html'), plano = dados.getData('text/plain');
  const arquivos = [...dados.items].filter(i => i.kind === 'file' && i.type.startsWith('image/')).map(i => i.getAsFile());
  e.preventDefault();
  const vazio = x => x && (x.nodeName === 'BR' || (!x.textContent.trim() && !x.querySelector?.('img')));
  if (html && texto(limpar(html))) {
    const semImagens = new DOMParser().parseFromString(limpar(html), 'text/html');
    semImagens.querySelectorAll('img').forEach(x => x.remove());
    // títulos viram parágrafo (tamanho padrão) e saem as linhas vazias do começo e do fim
    semImagens.querySelectorAll('h2,h3,h4').forEach(x => { const d = semImagens.createElement('div'); d.append(...x.childNodes); x.replaceWith(d); });
    const c = semImagens.body;
    while (vazio(c.firstChild)) c.firstChild.remove();
    while (vazio(c.lastChild)) c.lastChild.remove();
    document.execCommand('insertHTML', false, c.innerHTML);
  } else if (plano.trim()) document.execCommand('insertText', false, plano.replace(/\r/g, '').trim());
  else if (arquivos.length && caixa.closest('.f-q')) anexar(caixa.closest('form'), arquivos);
});
for (const evento of ['paste', 'drop']) document.addEventListener(evento, e => {
  const editor = e.target.closest?.('#editor') || e.target.parentElement?.closest('#editor'); if (!editor) return;
  const dados = e.clipboardData || e.dataTransfer;
  const imagens = [...dados.files].filter(f => f.type.startsWith('image/'));
  const html = dados.getData('text/html');
  if (!imagens.length && !html) return; // texto puro: comportamento normal
  e.preventDefault();
  if (html && texto(limpar(html))) document.execCommand('insertHTML', false, limpar(html));
  else inserirImagens(imagens);
});

async function iniciar() {
  if (sb) {
    const { data } = await sb.auth.getSession();
    if (!data.session) {
      $('#app').innerHTML = `<form class="card" id="f-login"><h2>Entrar</h2><div class="grid">
        ${campo('E-mail', 'email', 'type="email" required')}${campo('Senha', 'password', 'type="password" required')}</div>
        <button class="pri">Entrar</button></form>`;
      return;
    }
    $('#modo').innerHTML = '<button data-acao="sair">Sair</button>';
  } else $('#modo').innerHTML = '<span class="mu">Modo teste: dados só neste navegador</span>';
  await carregar();
  if (!tudo.editais.length) {
    const padrao = await inserir('editais', { nome: 'Banco Central' });
    // dados antigos do modo teste não tinham edital
    COM_EDITAL.forEach(t => tudo[t].forEach(x => x.edital_id ||= padrao.id));
    if (!sb) salvarLocal();
  }
  if (!tudo.editais.some(e => e.id === atual)) atual = (tudo.editais.find(e => e.nome === 'Banco Central') || tudo.editais[0]).id;
  desenhar();
}
iniciar();

/* ---------- tema claro / escuro ---------- */
{
  const botao = document.getElementById('tema');
  const claro = () => document.documentElement.dataset.tema === 'claro';
  const rotular = () => { botao.textContent = claro() ? '☾ Escuro' : '☀ Claro'; };
  botao.addEventListener('click', () => {
    const novo = claro() ? 'escuro' : 'claro';
    document.documentElement.dataset.tema = novo;
    try { localStorage.setItem('tema', novo); } catch {}
    rotular();
  });
  rotular();
}
