const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pct = v => v == null ? '—' : Math.round(v * 100) + '%';
const br = d => d ? d.split('-').reverse().join('/') : '—';
const TABS = { plano: 'Plano do dia', fila: 'O que estudar', edital: 'Edital', bateria: 'Baterias', roi: 'ROI', caderno: 'Enciclopédia', simulado: 'Simulados' };
const TIPOS = { desconhecimento: '#desconhecimento', esquecimento: '#esquecimento', teoria: '#teoria', pegadinha: '#pegadinha', desatencao: '#desatenção', lei_seca: '#lei_seca' };
// motivos de uma questão ir para revisão: os tipos de erro e o chute consciente (acertou sem saber)
const MOTIVOS = [...Object.values(TIPOS), '#chute_consciente'];
// quantas vezes cada motivo aparece (questão repetida conta cada vez)
const contarMotivos = qs => MOTIVOS.map(m => [m, qs.filter(q => q.motivo === m).reduce((s, q) => s + (q.vezes || 1), 0)]).filter(x => x[1]);
const tudo = { editais: [], nodes: [], baterias: [], simulados: [], agenda: [] };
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
let semana = null, diaSel = null, temaSel = null, editando = false, praticando = null, tab = 'plano', alvo = null, timer = null, fim = 0;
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
  } else tudo[t] = tudo[t].filter(x => x.id !== id);
  if (!sb) salvarLocal();
}

/* ---------- árvore ---------- */
const filhos = id => db.nodes.filter(n => (n.parent_id || null) === id).sort((a, b) => a.nome.localeCompare(b.nome, 'pt'));
const caminho = n => n.parent_id ? caminho(tudo.nodes.find(x => x.id === n.parent_id)) + ' > ' + n.nome : n.nome;
const folhas = () => db.nodes.filter(n => !db.nodes.some(f => f.parent_id === n.id))
  .map(n => ({ n, st: estado(n, db.baterias) }));
const opcoes = () => folhas().sort((a, b) => caminho(a.n).localeCompare(caminho(b.n), 'pt'))
  .map(({ n }) => `<option value="${n.id}" ${n.id === alvo ? 'selected' : ''}>${esc(caminho(n))}</option>`).join('');

async function importar(texto) {
  for (const linha of texto.split('\n')) {
    const [rota, peso] = linha.split('|');
    const partes = rota.split('>').map(s => s.trim()).filter(Boolean);
    if (partes.length > 3) { alert('Máximo de 3 níveis: ' + linha); continue; }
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

/* ---------- telas ---------- */
const campo = (rotulo, nome, extra = 'type="number" min="0" value="0"') =>
  `<label>${rotulo}<input name="${nome}" ${extra}></label>`;
const vazio = '<div class="card">Cadastre primeiro o seu edital na aba <b>Edital</b>.</div>';

const links = t => esc(t).replace(/https:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener">abrir</a>`);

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
    let inicio = '', codigo = '', link = ''; const titulo = [];
    for (const p of resto.filter(Boolean)) {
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
    eventos.push({ data, inicio, titulo: titulo.join(' | '), descricao: [codigo, link].filter(Boolean).join(' ') });
  });
  return { eventos, erros };
};
const formExtras = () => `<details class="card"><summary>Importar atividades extras</summary>
  <form id="f-extras"><label>Uma atividade por linha: data | horário | título | código do tema | link. Só data e título são obrigatórios.
  <textarea name="linhas" rows="6" required placeholder="30/12 | 14:00 | Questões de estatística | S01&#10;30/12 | Ler a lei seca"></textarea></label>
  <button class="pri">Importar</button></form></details>`;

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
  ? `<a href="https://www.tecconcursos.com.br/questoes/${idLimpo(q.ref)}" target="_blank" rel="noopener" title="Abrir a questão no TEC">ID ${idLimpo(q.ref)} ↗</a>`
  : q.ref ? `<span class="mu">ID ${esc(q.ref)}</span>` : '';
const questaoInfo = q => `${q.assunto ? `<span class="tipo">${esc(q.assunto)}</span>` : ''} ${linkID(q)}`;
// questão repetida = mesmo ID já guardado em algum tema
const repetida = ref => ref && tudo.nodes.flatMap(n => (n.questoes || []).map((q, i) => ({ n, q, i }))).filter(x => x.q.ref === ref);
const outrosTemas = (q, atualDele) => {
  const outros = (repetida(q.ref) || []).filter(x => x.n.id !== atualDele.id);
  return outros.length ? `<p class="mu">Também em: ${outros.map(x => `<button type="button" class="link" data-nota="${x.n.id}">${esc(x.n.nome)}</button>`).join(', ')}</p>` : '';
};
const camposQuestao = (q = {}) => {
  const multi = (q.alternativas?.length || 2) > 2;
  return `<label>ID da questão (opcional)<input name="ref" type="text" value="${esc(q.ref)}"></label>
    <label>Assunto (vira uma tag na Enciclopédia)<input name="assunto" list="assuntos" maxlength="120" required placeholder="Ex.: Semidistribuição de Solomonoff" value="${esc(q.assunto ? legivel(q.assunto) : '')}"></label>
    <datalist id="assuntos">${assuntos().map(t => `<option value="${esc(legivel(t))}">`).join('')}</datalist>
    ${botoes('Tipo', 'formato', [['ce', 'Certo/Errado'], ['multi', 'Múltipla escolha']], multi ? 'multi' : 'ce')}
    <div class="so-ce">${botoes('Gabarito', 'gabarito_ce', [[0, 'Certo'], [1, 'Errado']], multi ? undefined : q.gabarito)}</div>
    <div class="so-multi">${botoes('Gabarito', 'gabarito', [...'ABCDE'].map((l, i) => [i, l]), multi ? q.gabarito : undefined)}</div>
    ${botoes('Motivo da revisão', 'motivo', MOTIVOS.map(v => [v, v]), q.motivo)}
    ${q.enunciado ? `<label>Enunciado<textarea name="enunciado" rows="5">${esc(q.enunciado)}</textarea></label>` : ''}
    <label>Comentário (opcional)<textarea name="comentario" rows="5">${esc(q.comentario)}</textarea></label>`;
};
const formErro = () => `<div class="card"><h2>Cadastrar erro ou chute consciente</h2><p class="mu">O que for guardado aqui aparece na Enciclopédia, em "Resumo dos erros".</p>
  <form id="f-questao" class="f-q"><label>Tópico<select name="node_id" required>${opcoes()}</select></label>${camposQuestao()}<button class="pri">Guardar questão</button></form><div id="aviso-erro" role="status"></div></div>`;

const telas = {
  plano() {
    const importador = `<div class="card"><label>Importar agenda (arquivo .json)<input type="file" id="arq-agenda" accept=".json"></label></div>`;
    const datas = [...new Set(db.agenda.map(e => e.data))].sort();
    if (!datas.length) return formExtras() + importador;
    // Revisões pelo desempenho (logic.js). Vencidas aparecem em "hoje".
    const revs = {};
    folhas().forEach(({ n, st }) => { if (st.proxima) (revs[st.proxima < hoje() ? hoje() : st.proxima] ||= []).push({ n, st }); });
    const dia = diaSel || (revs[hoje()] ? hoje() : datas.find(d => d >= hoje()) || datas.at(-1));
    diaSel = dia;
    const inicio = semana || ([...datas, ...Object.keys(revs)].some(d => d >= hoje() && d < somaDias(hoje(), 7)) ? hoje() : dia);
    semana = inicio;
    const dias7 = [...Array(7)].map((_, i) => somaDias(inicio, i));
    // Os eventos D+1/D+7/D+30 da agenda ficam de fora: a revisão vem das baterias.
    const doPlano = d => db.agenda.filter(e => e.data === d && !e.titulo.startsWith('Revisão BCB'))
      .sort((a, b) => a.inicio.localeCompare(b.inicio) || a.titulo.localeCompare(b.titulo));
    const eventos = doPlano(dia);
    const itens = e => e.titulo.replace(/^BCB P3 – /, '').split(' + ').map(t => (e.inicio ? e.inicio + ' ' : '') + t);
    const semanaDe = d => new Date(d + 'T12:00').toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
    const colunas = dias7.map(d => {
      const doDia = doPlano(d);
      const feitos = doDia.filter(e => e.feito).length;
      const celula = chips => chips.length ? `<span class="cel">${chips.join('')}</span>` : '<span class="cel vazia"></span>';
      const estudo = doDia.flatMap(e => itens(e).map(t => `<span class="chip ${e.feito ? 'feito' : ''}">${esc(t)}</span>`));
      const revisar = (revs[d] || []).map(({ n, st }) => `<span class="chip rev ${st.proxima < hoje() ? 'atrasada' : ''}">${esc(n.nome)}</span>`);
      return `<button class="dia ${d === dia ? 'sel' : ''}" data-ver="${d}" aria-label="Ver ${br(d)}">
        <span class="topo"><span>${d === hoje() ? 'Hoje' : semanaDe(d)}</span><span>${br(d).slice(0, 5)}</span></span>
        <span class="topo"><span class="barra"><i style="width:${doDia.length ? feitos / doDia.length * 100 : 0}%"></i></span><span>${feitos}/${doDia.length}</span></span>
        ${celula(estudo)}${celula(revisar)}</button>`;
    }).join('');
    return `<div class="card row"><button data-semana="${somaDias(inicio, -7)}">← semana</button>
      <button data-semana="${hoje()}">Hoje</button><button data-semana="${datas.find(d => d >= hoje()) || datas.at(-1)}">Próximo do plano</button>
      <button data-semana="${somaDias(inicio, 7)}">semana →</button><input type="date" id="sel-dia" value="${dia}" aria-label="Ir para a data">
      <span class="mu">Azul = estudo · verde = revisão · vermelho = atrasada</span></div>
      ${formExtras()}
      <div class="scroll"><div class="agenda">${colunas}</div></div>
      <h2>${br(dia)}</h2>
      ${eventos.length || revs[dia] ? '' : '<div class="card">Nada planejado nesta data.</div>'}
      ${revs[dia] ? `<div class="card"><h2>Revisões</h2>${revs[dia].map(({ n, st }) => `<div class="node"><b>${esc(n.nome)}</b>
        <span class="mu ${st.proxima < hoje() ? 'bad' : ''}">prevista para ${br(st.proxima)} · último acerto ${pct(st.atual)}</span>
        <button data-acao="registrar" data-id="${n.id}">Registrar</button></div>`).join('')}</div>` : ''}
      ${eventos.map(e => {
        const codigos = [...new Set(e.descricao.match(/\b[PIRLBGESAMQD]\d{2}\b/g) || [])];
        const botoes = codigos.map(c => db.nodes.find(n => n.nome.startsWith(c + ' '))).filter(Boolean)
          .map(n => `<button data-acao="registrar" data-id="${n.id}">Registrar ${esc(n.nome.split(' ')[0])}</button>`).join('');
        return `<div class="card"><h2>${e.inicio ? esc(e.inicio) + ' · ' : ''}${esc(e.titulo)}</h2>
          <p style="white-space:pre-wrap;overflow-wrap:anywhere">${links(e.descricao)}</p>
          <div class="row">${botoes}<label class="row"><input type="checkbox" data-feito="${e.id}" ${e.feito ? 'checked' : ''}> Feito</label></div></div>`;
      }).join('')}`;
  },

  fila() {
    // empate no score: segue a ordem em que o tópico aparece na agenda
    const agenda = db.agenda.filter(e => !e.titulo.startsWith('Revisão')).sort((x, y) => x.data.localeCompare(y.data));
    const quando = n => { const c = n.nome.split(' ')[0]; return agenda.find(e => e.descricao.includes(c + ' '))?.data || '9999'; };
    const f = ordenarFila(folhas().map(x => ({ ...x, q: quando(x.n) })).sort((x, y) => x.q.localeCompare(y.q) || caminho(x.n).localeCompare(caminho(y.n), 'pt')));
    if (!f.length) return vazio;
    const raiz = n => n.parent_id ? raiz(db.nodes.find(x => x.id === n.parent_id)) : n.nome;
    const linhas = f.map(({ n, st }, i) => {
      const [, codigo = '—', titulo = n.nome] = n.nome.match(/^([A-Z]\d{2}) (.*)$/) || [];
      const bs = db.baterias.filter(b => b.node_id === n.id);
      const min = bs.reduce((t, b) => t + b.minutos, 0);
      const tipo = st.vencida ? 'Revisão' : st.ultima ? 'Questões' : 'Teoria';
      return `<tr><td><span class="ponto ${bs.some(b => b.data === hoje()) ? 'hoje' : ''}"></span></td>
        <td><span class="num">${i + 1}</span></td><td>${esc(raiz(n))}</td><td><span class="tipo">${tipo}</span></td>
        <td class="titulo"><button class="link" data-acao="registrar" data-id="${n.id}" title="Registrar bateria">${esc(titulo)}</button></td>
        <td class="estrelas" aria-label="${n.peso} de 5">${'★'.repeat(n.peso)}<span>${'☆'.repeat(5 - n.peso)}</span></td>
        <td>${String(min / 60 | 0).padStart(2, '0')}h ${String(min % 60).padStart(2, '0')}m</td>
        <td>${pct(st.recente)}</td><td>${esc(codigo)}</td></tr>`;
    }).join('');
    return `<div class="card row"><span>Bloco de 50 min: <b>${esc(f[0].n.nome)}</b></span>
      <button class="pri" data-acao="timer">Iniciar 50 min</button><span class="big" id="relogio"></span></div>
      <details class="card tabela" open><summary>Principais <span class="mu">${f.length} tópicos</span></summary><div class="scroll"><table>
      <tr><th></th><th>#</th><th>Disciplina</th><th>Tipo</th><th>Título</th><th title="Peso no edital">Peso</th><th>Tempo</th><th>Desempenho</th><th>Código</th></tr>${linhas}</table></div></details>`;
  },

  edital() {
    const arvore = (pai, nivel) => filhos(pai).map(n => {
      const folha = !filhos(n.id).length;
      const st = folha && estado(n, db.baterias);
      return `<div class="node" style="padding-left:${nivel * 20}px"><b>${esc(n.nome)}</b>
        ${folha ? `<span class="mu">score ${st.score.toFixed(1)} · ${pct(st.atual)} · rev. ${br(st.proxima)}</span>
        <label class="row">peso <select data-peso="${n.id}">${[1, 2, 3, 4, 5].map(i => `<option ${i === n.peso ? 'selected' : ''}>${i}</option>`).join('')}</select></label>` : ''}
        <button data-acao="apagar" data-t="nodes" data-id="${n.id}" title="Apagar">✕</button></div>` + arvore(n.id, nivel + 1);
    }).join('');
    return `<form class="card" id="f-edital"><h2>Adicionar ao edital</h2>
      <p class="mu">Um por linha: <code>Matéria &gt; Assunto &gt; Subtópico | peso (1 a 5)</code></p>
      <textarea name="texto" required placeholder="Direito Constitucional > Direitos Fundamentais > Remédios constitucionais | 5"></textarea>
      <button class="pri">Adicionar</button></form>
      <div class="card"><h2>Árvore</h2>${arvore(null, 0) || '<p class="mu">Vazia.</p>'}</div>`;
  },

  bateria() {
    if (!db.nodes.length) return vazio;
    return `<form class="card" id="f-bateria"><h2>Registrar bateria</h2>
      <label>Tópico<select name="node_id" required>${opcoes()}</select></label><br>
      <div class="grid">${campo('Data', 'data', `type="date" value="${hoje()}" max="${hoje()}" required`)}
      ${campo('Total de questões', 'total', 'type="number" min="1" required')}
      ${campo('Acertos', 'acertos', 'type="number" min="0" required')}
      ${campo('Dos acertos, chutes conscientes', 'chutes')}${campo('Minutos', 'minutos')}</div>
      <button class="pri">Salvar</button></form>
      ${formErro()}
      <div class="card"><h2>Histórico</h2><div class="scroll"><table><tr><th>Data</th><th>Tópico</th><th>Acertos</th><th>Chutes</th><th>Min</th><th></th></tr>
      ${[...db.baterias].sort((a, b) => b.data.localeCompare(a.data)).slice(0, 30).map(b => `<tr><td>${br(b.data)}</td>
      <td>${esc(caminho(db.nodes.find(n => n.id === b.node_id)))}</td><td>${b.acertos}/${b.total}</td><td>${b.chutes}</td><td>${b.minutos}</td>
      <td><button data-acao="apagar" data-t="baterias" data-id="${b.id}">✕</button></td></tr>`).join('')}</table></div></div>`;
  },

  roi() {
    const pts = folhas().filter(x => x.st.recente != null)
      .sort((a, b) => b.n.peso * (1 - b.st.recente) - a.n.peso * (1 - a.st.recente));
    if (!pts.length) return '<div class="card">Registre ao menos uma bateria para ver o gráfico.</div>';
    const X = v => 50 + v * 530, Y = p => 330 - (p - 0.5) * 60;
    const usados = {};
    const bolas = pts.map(({ n, st }, i) => {
      const k = `${Math.round(st.recente * 20)}-${n.peso}`, d = usados[k] = (usados[k] ?? -1) + 1;
      const critico = n.peso >= 4 && st.recente < 0.75;
      return `<g><title>${esc(caminho(n))}: ${pct(st.recente)}, peso ${n.peso}</title>
        <circle cx="${X(st.recente) + d * 14}" cy="${Y(n.peso)}" r="10" fill="var(--${critico ? 'bad' : 'ac'})"/>
        <text x="${X(st.recente) + d * 14}" y="${Y(n.peso) + 4}" text-anchor="middle" style="fill:var(--bg);font-size:11px">${i + 1}</text></g>`;
    }).join('');
    const erros = contarMotivos(db.nodes.flatMap(n => n.questoes || [])).map(([m, c]) => `${esc(m)}: <b>${c}</b>`).join(' · ')
      || '<span class="mu">Cadastre as questões erradas na tela Baterias.</span>';
    return `<div class="card"><h2>Matriz de gargalos</h2><p class="mu">Canto superior esquerdo = alto peso e baixo acerto (últimas 3 sessões).</p>
      <svg viewBox="0 0 600 370" role="img" aria-label="Peso por percentual de acerto">
      <rect x="50" y="30" width="${X(.75) - 50}" height="${Y(3.5) - 30}" fill="var(--bad)" opacity=".1"/>
      <path d="M50 30V330H580" fill="none" stroke="var(--ln)"/>
      <path d="M${X(.75)} 30V330M50 ${Y(3.5)}H580" stroke="var(--ln)" stroke-dasharray="4"/>
      ${[0, .25, .5, .75, 1].map(v => `<text x="${X(v)}" y="348" text-anchor="middle">${v * 100}%</text>`).join('')}
      ${[1, 2, 3, 4, 5].map(p => `<text x="35" y="${Y(p) + 4}">${p}</text>`).join('')}
      <text x="315" y="366" text-anchor="middle">% de acerto</text><text x="8" y="18">peso</text>${bolas}</svg>
      <ol>${pts.map(({ n, st }) => `<li>${esc(caminho(n))} <span class="mu">peso ${n.peso} · ${pct(st.recente)}</span></li>`).join('')}</ol></div>
      <div class="card"><h2>Motivos de erro (questões cadastradas)</h2>${erros}</div>`;
  },

  caderno() {
    const temas = doCaderno().sort((x, y) => caminho(x).localeCompare(caminho(y), 'pt'));
    if (!temas.length) return filtroWiki || filtrando()
      ? `<div class="card">${seletorWiki()}<p class="mu">Nada encontrado com estes filtros.</p></div>` : vazio;
    const n = temas.find(x => x.id === temaSel) || temas[0];
    temaSel = n.id;
    const materias = [...new Set(temas.map(t => raizDe(t).nome))].sort((x, y) => x.localeCompare(y, 'pt'));
    const nomeTema = x => caminho(x).split(' > ').slice(1).join(' > ') || x.nome;
    const temConteudo = x => (x.resumo || x.nota || x.pegadinhas || (x.questoes || []).length);
    const indice = materias.map(m => `<details ${m === raizDe(n).nome ? 'open' : ''}><summary>${esc(m)}</summary>
      ${temas.filter(t => raizDe(t).nome === m).map(t => `<button class="verbete ${t === n ? 'on' : ''}" data-nota="${t.id}"
        data-busca="${esc([caminho(t), texto(corpo(t)), ...(t.questoes || []).flatMap(q => [q.ref, q.assunto, q.assunto && legivel(q.assunto)])].join(' ').toLowerCase())}">${esc(nomeTema(t))}
        ${temConteudo(t) ? '' : '<span class="mu">(vazio)</span>'} ${selo(t)}</button>`).join('')}</details>`).join('');
    return `<div class="wiki"><aside class="card">${seletorWiki()}<input id="busca" type="search" placeholder="Buscar na enciclopédia" aria-label="Buscar">
      ${indice}</aside><div>${artigo(n)}${abaWiki === 'erros' && !editando && !praticando ? tabelaPrioridade(temas) : ''}</div></div>
      <div class="card row"><button data-acao="md">Exportar em Markdown</button></div>`;
  },

  simulado() {
    const linhas = [...db.simulados].sort((a, b) => b.data.localeCompare(a.data)).map(s => {
      const total = s.certas + s.erradas + s.brancos;
      const ini = s.ini_total ? s.ini_acertos / s.ini_total : null, f = s.fim_total ? s.fim_acertos / s.fim_total : null;
      const dif = ini != null && f != null ? Math.round((f - ini) * 100) : null;
      return `<tr><td>${br(s.data)}</td><td>${esc(s.nome)}</td><td><b>${+(s.certas - s.erradas * s.penalidade).toFixed(2)}</b> / ${total}</td>
        <td>${(s.minutos / total).toFixed(1)} min</td><td>${pct(ini)} → ${pct(f)}
        ${dif == null ? '' : `<span class="${dif <= -10 ? 'bad' : 'ok'}">(${dif > 0 ? '+' : ''}${dif} p.p.${dif <= -10 ? ', possível fadiga' : ''})</span>`}</td>
        <td><button data-acao="apagar" data-t="simulados" data-id="${s.id}">✕</button></td></tr>`;
    }).join('');
    return `<form class="card" id="f-simulado"><h2>Registrar simulado</h2>
      <div class="grid">${campo('Nome', 'nome', 'required')}${campo('Data', 'data', `type="date" value="${hoje()}" required`)}
      ${campo('Certas', 'certas')}${campo('Erradas', 'erradas')}${campo('Em branco', 'brancos')}
      <label>Penalidade por erro<select name="penalidade"><option value="0">Nenhuma</option><option value="1">1 erro anula 1 certa</option>
      <option value="0.5">−0,5 por erro</option><option value="0.25">−0,25 por erro</option></select></label>
      ${campo('Duração (min)', 'minutos', 'type="number" min="1" required')}
      ${campo('1ª hora: acertos', 'ini_acertos')}${campo('1ª hora: questões', 'ini_total')}
      ${campo('Última hora: acertos', 'fim_acertos')}${campo('Última hora: questões', 'fim_total')}</div>
      <button class="pri">Salvar</button></form>
      <div class="card"><h2>Resultados</h2><div class="scroll"><table><tr><th>Data</th><th>Simulado</th><th>Nota líquida</th><th>Por questão</th><th>1ª → última hora</th><th></th></tr>${linhas}</table></div></div>`;
  }
};

function desenhar() {
  $('#edital').innerHTML = `<label class="row">Edital <select id="sel-edital">${tudo.editais.map(e =>
    `<option value="${e.id}" ${e.id === atual ? 'selected' : ''}>${esc(e.nome)}</option>`).join('')}
    <option value="novo">+ Novo edital…</option></select></label>`;
  $('#nav').innerHTML = Object.entries(TABS).map(([k, v]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${v}</button>`).join('');
  $('#app').innerHTML = telas[tab]();
  $('#app').className = ['plano', 'fila', 'caderno'].includes(tab) ? 'larga' : '';
  $('#edital').hidden = tab === 'caderno';
  relogio();
}

/* ---------- ações ---------- */
function relogio() {
  const el = $('#relogio');
  if (!el || !fim) return;
  const s = Math.max(0, Math.round((fim - Date.now()) / 1000));
  el.textContent = s ? `${String(s / 60 | 0).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : 'Bloco concluído!';
}
function baixar(nome, texto, tipo) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([texto], { type: tipo }));
  a.download = nome; a.click(); URL.revokeObjectURL(a.href);
}
// a enciclopédia é comum a todos os editais: ignora o seletor do topo e tem o próprio filtro por etiqueta
let filtroWiki = '';
let editQ = null; // questão em edição
let abaWiki = 'artigo'; // artigo | erros | novo
const fq = { assunto: '', motivo: '', formato: '' }; // filtros das questões
const filtrando = () => Object.values(fq).some(Boolean);
const casa = q => (!fq.assunto || q.assunto === fq.assunto) && (!fq.motivo || q.motivo === fq.motivo)
  && (!fq.formato || (q.alternativas.length === 2 ? 'ce' : 'multi') === fq.formato);
const limparFiltros = () => Object.assign(fq, { assunto: '', motivo: '', formato: '' });
const doCaderno = () => tudo.nodes.filter(n => (!filtroWiki || n.edital_id === filtroWiki || (n.tags || []).includes(filtroWiki))
  && !tudo.nodes.some(f => f.parent_id === n.id) && (!filtrando() || (n.questoes || []).some(casa)));
const filtroQ = (chave, rotuloF, todos, opcoesF) => `<label>${rotuloF}<select data-fq="${chave}"><option value="">${todos}</option>${opcoesF.map(([v, t]) =>
  `<option value="${esc(v)}" ${fq[chave] === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
const seletorWiki = () => `<label>Filtrar por edital<select id="filtro-wiki"><option value="">Todos os editais</option>${tudo.editais.map(e =>
  `<option value="${e.id}" ${e.id === filtroWiki ? 'selected' : ''}>${esc(e.nome)}</option>`).join('')}</select></label>
  ${filtroQ('assunto', 'Assunto', 'Todos os assuntos', assuntos().map(t => [t, t]))}
  ${filtroQ('motivo', 'Motivo do erro', 'Todos os motivos', MOTIVOS.map(m => [m, m]))}
  ${filtroQ('formato', 'Tipo de questão', 'Todos os tipos', [['ce', 'Certo/Errado'], ['multi', 'Múltipla escolha']])}`;
const raizDe = n => n.parent_id ? raizDe(tudo.nodes.find(x => x.id === n.parent_id)) : n;
const nomesEditais = n => [n.edital_id, ...(n.tags || [])].map(id => tudo.editais.find(e => e.id === id)?.nome).filter(Boolean)
  .map(s => s.replace(/\s+/g, '_'));
// Prioridade de revisão pelos erros das últimas 3 sessões (chute consciente conta como erro)
const prioridade = n => {
  const bs = tudo.baterias.filter(b => b.node_id === n.id);
  if (!bs.length) return null;
  const datas = [...new Set(bs.map(b => b.data))].sort().slice(-3);
  const ult = bs.filter(b => datas.includes(b.data));
  const total = ult.reduce((s, b) => s + b.total, 0);
  const erros = ult.reduce((s, b) => s + b.total - b.acertos + b.chutes, 0);
  const erro = erros / total;
  const [nivel, ordem, cor] = erro >= .3 ? (n.peso >= 4 ? ['Crítica', 0, 'bad'] : ['Alta', 1, 'bad'])
    : erro >= .15 ? ['Média', 2, 'ac'] : ['Baixa', 3, 'ok'];
  const recentes = (n.questoes || []).filter(q => !q.datas || q.datas.some(d => d >= datas[0]));
  const comum = contarMotivos(recentes).sort((a, b) => b[1] - a[1])[0];
  return { nivel, ordem, cor, erro, erros, total, peso: n.peso, principal: comum?.[0] || '—' };
};
const selo = n => { const p = prioridade(n); return p ? `<span class="tipo"><span class="quadrado" style="background:var(--${p.cor})"></span>${p.nivel}</span>` : ''; };
const tabelaPrioridade = temas => {
  const lista = temas.map(n => ({ n, p: prioridade(n) })).filter(x => x.p)
    .sort((a, b) => a.p.ordem - b.p.ordem || b.p.peso * b.p.erro - a.p.peso * a.p.erro);
  return `<div class="card"><h2>Prioridade de revisão</h2>
    <p class="mu">Erro nas últimas 3 sessões: 30% ou mais = Alta (Crítica se peso 4 ou 5) · 15% a 29% = Média · abaixo de 15% = Baixa.</p>
    ${lista.length ? `<div class="scroll"><table><tr><th>Prioridade</th><th>Tema</th><th>Erros</th><th>Erro mais comum</th></tr>${lista.map(({ n, p }) =>
      `<tr><td>${selo(n)}</td><td><button class="link" data-nota="${n.id}">${esc(caminho(n))}</button></td>
      <td>${p.erros}/${p.total} (${pct(p.erro)})</td><td>${p.principal}</td></tr>`).join('')}</table></div>`
      : '<p class="mu">Registre baterias para classificar os temas.</p>'}</div>`;
};
// texto simples com "## título", "- item" e **negrito**
const formatar = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').split('\n')
  .map(l => l.startsWith('## ') ? `<h3>${l.slice(3)}</h3>` : l.startsWith('- ') ? `<li>${l.slice(2)}</li>` : l ? `<p>${l}</p>` : '').join('');
const botoes = (titulo, nome, opcoes, marcado) => `<fieldset class="row"><legend class="mu">${titulo}</legend>${opcoes.map(([v, t]) =>
  `<label class="row tipo"><input type="radio" name="${nome}" value="${v}" ${v === marcado ? 'checked' : ''}> ${t}</label>`).join('')}</fieldset>`;
// artigo: texto livre em HTML. SECOES só serve para converter o que foi escrito no formato antigo.
const SECOES = { resumo: 'Resumo do tema', nota: 'Regras de ouro', pegadinhas: 'Pegadinhas' };
const PERMITIDAS = 'P DIV BR B STRONG I EM U S H2 H3 H4 UL OL LI IMG A TABLE TBODY THEAD TR TD TH BLOCKQUOTE PRE CODE SPAN SUB SUP'.split(' ');
// mantém só as tags acima e os endereços seguros (texto colado de sites pode trazer scripts)
const limpar = html => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,template,svg,math,noscript').forEach(x => x.remove());
  [...doc.body.querySelectorAll('*')].reverse().forEach(el => {
    if (!PERMITIDAS.includes(el.tagName)) return el.replaceWith(...el.childNodes);
    const src = el.getAttribute('src') || '', href = el.getAttribute('href') || '';
    [...el.attributes].forEach(a => el.removeAttribute(a.name));
    if (el.tagName === 'IMG') /^(data:image\/(png|jpe?g|gif|webp);|https:)/i.test(src) ? el.setAttribute('src', src) : el.remove();
    if (el.tagName === 'A' && /^https?:/i.test(href)) { el.setAttribute('href', href); el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener'); }
  });
  return doc.body.innerHTML;
};
const HTML = '<!--html-->';
const corpo = n => (n.resumo || '').startsWith(HTML) ? limpar(n.resumo)
  : Object.entries(SECOES).filter(([k]) => n[k]).map(([k, v]) => (k === 'resumo' ? '' : `<h3>${v}</h3>`) + formatar(n[k])).join('');
const texto = html => new DOMParser().parseFromString(html.replace(/<\/(p|div|h\d|li)>|<br>/g, '$& '), 'text/html').body.textContent.trim();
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
// reduz a imagem (máx. 1400 px) e a devolve embutida, para ser salva junto com o texto
const reduzir = async arquivo => {
  const img = await createImageBitmap(arquivo);
  const escala = Math.min(1, 1400 / img.width);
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
const letra = i => 'ABCDE'[i];
const rotulo = (a, i) => a === letra(i) ? a : `${letra(i)}) ${esc(a)}`;
const linksTEC = n => {
  const codigo = n.nome.split(' ')[0];
  return [...new Set(tudo.agenda.filter(e => e.edital_id === n.edital_id).flatMap(e => e.descricao.split('\n'))
    .filter(l => l.startsWith(codigo + ' ') && l.includes('https://')).map(l => l.slice(l.indexOf('https://')).trim()))];
};
const artigo = n => {
  const st = estado(n, tudo.baterias);
  const qs = n.questoes || [];
  const etiquetas = tudo.editais.map(e => `<label class="row tipo"><input type="checkbox" data-tag="${e.id}"
    ${e.id === n.edital_id || (n.tags || []).includes(e.id) ? 'checked' : ''} ${e.id === n.edital_id ? 'disabled' : ''}> ${esc(e.nome)}</label>`).join(' ');
  const topo = `<div class="mu">${esc(caminho(n))}</div><h2 class="big">${esc(n.nome)}</h2>
    <div class="row">${selo(n)} ${etiquetas}<span class="mu">último acerto ${pct(st.atual)} · próxima revisão ${br(st.proxima)}</span></div>
    <div class="row">${[...new Set(qs.map(q => q.assunto).filter(Boolean))].map(t => `<button type="button" class="tipo" data-assunto="${esc(t)}" title="Ver temas com esta tag">${esc(t)}</button>`).join('')}</div>`;

  if (praticando) {
    const feitas = Object.keys(praticando).length, certas = qs.filter((q, i) => praticando[i] === q.gabarito).length;
    return `<div class="card">${topo}</div>${qs.map((q, i) => `<div class="card"><div class="row"><b>${i + 1}.</b>${questaoInfo(q)}</div>${q.enunciado ? `<p style="white-space:pre-wrap">${esc(q.enunciado)}</p>` : ''}
      ${q.alternativas.map((a, j) => {
        const marcou = i in praticando;
        const cls = !marcou ? '' : j === q.gabarito ? 'certa' : j === praticando[i] ? 'errada' : '';
        return `<button class="alt ${cls}" data-wiki="resp" data-q="${i}" data-alt="${j}" ${marcou ? 'disabled' : ''}>${rotulo(a, j)}</button>`;
      }).join('')}
      ${i in praticando ? `<p class="${praticando[i] === q.gabarito ? 'ok' : 'bad'}">${praticando[i] === q.gabarito ? 'Acertou' : 'Errou. Gabarito: ' + letra(q.gabarito)}</p>
        ${q.motivo ? `<p class="mu">${esc(q.motivo)}</p>` : ''}${q.comentario ? `<p class="comentario">${esc(q.comentario)}</p>` : ''}` : ''}</div>`).join('')}
      <div class="card row"><span>${certas} de ${feitas} respondidas (${qs.length} no total)</span>
      <button class="pri" data-wiki="gravar" ${feitas ? '' : 'disabled'}>Registrar como bateria</button><button data-wiki="sair">Voltar ao artigo</button></div>`;
  }

  if (editando) return `<form class="card" id="f-artigo">${topo}
    <div class="row ferramentas">${[['bold', '<b>N</b>', 'Negrito'], ['italic', '<i>I</i>', 'Itálico'], ['formatBlock:h3', 'Título', 'Título'], ['formatBlock:p', 'Texto', 'Texto normal'], ['insertUnorderedList', '• Lista', 'Lista']]
      .map(([c, r, t]) => `<button type="button" data-cmd="${c}" title="${t}">${r}</button>`).join('')}
    <label class="botao">Inserir imagem<input type="file" id="arq-imagem" accept="image/*" multiple hidden></label>
    <span class="mu">Também dá para colar (Ctrl+V) ou arrastar imagens.</span></div>
    <div id="editor" class="texto" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Texto do artigo">${corpo(n) || '<p><br></p>'}</div>
    <button class="pri">Salvar artigo</button> <button type="button" data-wiki="cancelar">Cancelar</button></form>`;

  const tec = linksTEC(n);
  const abas = [['artigo', 'Artigo'], ['erros', `Resumo dos erros (${qs.length})`]];
  const cabecalho = `<div class="card">${topo}
    <div class="row acoes"><button data-wiki="praticar" ${qs.length ? '' : 'disabled'}>Refazer questões (${qs.length})</button>
    ${tec.map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener">Caderno TEC ${tec.length > 1 ? i + 1 : ''}</a>`).join('')}
    <button data-acao="registrar" data-id="${n.id}">Registrar bateria</button></div></div>
    <div class="row subabas">${abas.map(([k, v]) => `<button data-wiki="aba" data-aba="${k}" class="${abaWiki === k ? 'on' : ''}">${v}</button>`).join('')}</div>`;

  if (abaWiki === 'erros') {
    const motivos = MOTIVOS.map(t => [t, qs.filter(q => q.motivo === t).length]).filter(x => x[1]);
    return `${cabecalho}<section class="card"><h2>Resumo dos erros</h2>
      ${motivos.length ? `<div class="row">${motivos.map(([t, c]) => `<span class="tipo">${esc(t)}: ${c}</span>`).join('')}</div>` : ''}
      ${qs.map((q, i) => !casa(q) ? '' : editQ === i ? `<form class="questao f-q" id="f-editar-q" data-q="${i}"><b>Editar questão ${i + 1}</b>${camposQuestao(q)}
      <button class="pri">Salvar alterações</button> <button type="button" data-wiki="cancelar-q">Cancelar</button></form>` : `<div class="questao" id="questao-${i}">
      <div class="row"><b>Questão ${i + 1}</b>${q.vezes > 1 ? `<span class="tipo bad">repetida ${q.vezes}x</span>` : ''}${linkID(q)}${q.motivo ? `<span class="tipo">${esc(q.motivo)}</span>` : ''}
      <button data-wiki="editar-q" data-q="${i}">Editar</button><button data-wiki="apagar-q" data-q="${i}" title="Apagar questão">✕</button></div>
      <div class="row">${q.assunto ? `<span class="tipo">${esc(q.assunto)}</span>` : ''}${q.datas ? `<span class="mu">cadastrada em ${q.datas.map(br).join(', ')}</span>` : ''}</div>${outrosTemas(q, n)}${q.enunciado ? `<p>${esc(q.enunciado)}</p>` : ''}
      <p class="ok"><b>Gabarito: ${esc(q.alternativas[q.gabarito])}</b></p>
      ${q.comentario ? `<p class="comentario">${esc(q.comentario)}</p>` : ''}</div>`).join('')
      || '<p class="mu">Nenhum erro cadastrado neste tema. O cadastro é feito na tela Baterias: clique em "Registrar bateria" acima.</p>'}</section>`;
  }

  return `${cabecalho}<article class="card"><button data-wiki="editar">Editar artigo</button>
    <div class="texto">${corpo(n) || '<p class="mu">Artigo ainda vazio. Clique em "Editar artigo" para escrever.</p>'}</div></article>`;
};
const comNota = () => doCaderno().filter(n => n.resumo || n.nota || n.pegadinhas || (n.questoes || []).length).sort((a, b) => caminho(a).localeCompare(caminho(b), 'pt'));

document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const { tab: t, acao, id, ver, semana: sem, nota } = b.dataset;
  if (nota) { temaSel = nota; editQ = null; editando = false; praticando = null; desenhar(); scrollTo(0, 0); }
  if (ver) { diaSel = ver; desenhar(); }
  if (sem) { semana = diaSel = sem; desenhar(); }
  if (t) { tab = t; desenhar(); }
  if (acao === 'ver-erros') { temaSel = id; abaWiki = 'erros'; filtroWiki = ''; limparFiltros(); editando = false; praticando = null; tab = 'caderno'; desenhar(); }
  if (acao === 'registrar') {
    const no = tudo.nodes.find(x => x.id === id); // pela enciclopédia o tema pode ser de outro edital
    if (no && no.edital_id !== atual) { atual = no.edital_id; guardarEscolha(); }
    alvo = id; tab = 'bateria'; desenhar();
  }
  if (acao === 'timer') { fim = Date.now() + 50 * 60000; clearInterval(timer); timer = setInterval(relogio, 1000); relogio(); }
  if (acao === 'apagar' && confirm('Apagar? Se for um nó do edital, os filhos e as baterias também serão apagados.')) { await apagar(b.dataset.t, id); desenhar(); }
  if (acao === 'md') baixar('enciclopedia.md', comNota().map(n => [`# ${caminho(n)}`, nomesEditais(n).map(t => '#' + t).join(' '),
    paraMd(corpo(n)),
    ...(n.questoes || []).map((q, i) => `### Questão ${i + 1}${q.ref ? ` (ID ${q.ref})` : ''}\n\n${[q.assunto, q.enunciado].filter(Boolean).join('\n\n')}\n\n${q.alternativas.map(rotulo).join('\n')}\n\nGabarito: ${letra(q.gabarito)}. ${q.motivo ? `(${q.motivo}) ` : ''}${q.comentario}`)
  ].join('\n\n')).join('\n\n'), 'text/markdown');
  if (acao === 'sair') { await sb.auth.signOut(); location.reload(); }
});
document.addEventListener('change', async e => {
  if (e.target.dataset.peso) { await atualizar('nodes', e.target.dataset.peso, { peso: +e.target.value }); desenhar(); }
  if (e.target.id === 'filtro-wiki') { filtroWiki = e.target.value; temaSel = null; editando = false; praticando = null; desenhar(); }
  if (e.target.dataset.fq) {
    fq[e.target.dataset.fq] = e.target.value; temaSel = editQ = null; editando = false; praticando = null;
    if (filtrando()) abaWiki = 'erros';
    desenhar();
  }
  if (e.target.dataset.tag) {
    const tags = tudo.nodes.find(x => x.id === temaSel).tags || [], id = e.target.dataset.tag;
    await atualizar('nodes', temaSel, { tags: e.target.checked ? [...tags, id] : tags.filter(t => t !== id) });
    if (!editando) desenhar();
  }
  if (e.target.dataset.feito) { await atualizar('agenda', e.target.dataset.feito, { feito: e.target.checked }); desenhar(); }
  if (e.target.id === 'sel-dia' && e.target.value) { semana = diaSel = e.target.value; desenhar(); }
  if (e.target.id === 'arq-agenda') {
    try { await importarAgenda(JSON.parse(await e.target.files[0].text())); desenhar(); }
    catch (err) { alert('Não foi possível importar: ' + err.message); }
  }
  if (e.target.id === 'sel-edital') {
    if (e.target.value === 'novo') {
      const nome = prompt('Nome do novo edital (ex.: SEFAZ BA)')?.trim();
      if (nome) atual = (await inserir('editais', { nome })).id;
    } else atual = e.target.value;
    guardarEscolha(); diaSel = semana = alvo = temaSel = praticando = null; editando = false; desenhar();
  }
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, d = Object.fromEntries(new FormData(form));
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
      const vazio = !texto(html) && !html.includes('<img');
      await atualizar('nodes', temaSel, { resumo: vazio ? '' : HTML + html, nota: '', pegadinhas: '' });
      editando = false;
    }
    if (form.id === 'f-questao') {
      const ce = d.formato === 'ce';
      const alternativas = ce ? ['Certo', 'Errado'] : [...'ABCDE']; // o texto da questão fica no TEC; aqui só o gabarito
      const marcado = ce ? d.gabarito_ce : d.gabarito, gabarito = +marcado;
      if (marcado === undefined) return alert('Clique no gabarito.');
      const assunto = padronizar(d.assunto);
      if (!assunto) return alert('Escreva o assunto.');
      const no = tudo.nodes.find(x => x.id === d.node_id);
      const ref = idLimpo(d.ref), lista = [...(no.questoes || [])];
      const pos = ref ? lista.findIndex(q => q.ref === ref) : -1, antes = lista[pos];
      const questao = { ...antes, assunto, alternativas, gabarito, ref, motivo: d.motivo || antes?.motivo || '', comentario: d.comentario || antes?.comentario || '' };
      // data de cada vez que o erro foi cadastrado (questões antigas não têm)
      questao.datas = [...(antes?.datas || []), hoje()];
      if (antes) { questao.vezes = (antes.vezes || 1) + 1; lista[pos] = questao; } else lista.push(questao);
      await atualizar('nodes', no.id, { questoes: lista });
      // sem redesenhar a tela: não apaga o que estiver preenchido na bateria
      form.reset(); form.elements.node_id.value = no.id;
      $('#assuntos').innerHTML = assuntos().map(t => `<option value="${esc(legivel(t))}">`).join('');
      $('#aviso-erro').innerHTML = `<p class="ok">${antes ? `Questão repetida (${questao.vezes}ª vez), atualizada` : 'Questão guardada'} com a tag <b>${esc(assunto)}</b> em ${esc(no.nome)} (${no.questoes.length} no tema).
        <button type="button" class="link" data-acao="ver-erros" data-id="${no.id}">Ver na Enciclopédia</button></p>`;
      return;
    }
    if (form.id === 'f-editar-q') {
      const no = tudo.nodes.find(x => x.id === temaSel), pos = +form.dataset.q, antes = no.questoes[pos];
      const ce = d.formato === 'ce', marcado = ce ? d.gabarito_ce : d.gabarito;
      if (marcado === undefined) return alert('Clique no gabarito.');
      // mesma tag com outra grafia: vale a correção digitada
      const assunto = antes.assunto && chaveTag(d.assunto) === chaveTag(antes.assunto) ? tagDe(d.assunto) : padronizar(d.assunto);
      if (!assunto) return alert('Escreva o assunto.');
      const comum = { assunto, alternativas: ce ? ['Certo', 'Errado'] : [...'ABCDE'], gabarito: +marcado, ref: idLimpo(d.ref), comentario: d.comentario };
      const questao = { ...antes, ...comum, motivo: d.motivo || '' };
      if ('enunciado' in d) questao.enunciado = d.enunciado;
      // a mesma questão (mesmo ID) em outros temas recebe o mesmo conteúdo
      const copias = (repetida(antes.ref) || []).filter(x => x.n.id !== no.id).map(x => x.n);
      await atualizar('nodes', no.id, { questoes: no.questoes.map((q, i) => i === pos ? questao : q) });
      for (const n of copias) await atualizar('nodes', n.id, { questoes: n.questoes.map(q => q.ref === antes.ref ? { ...q, ...comum } : q) });
      editQ = null;
    }
    if (form.id === 'f-bateria') {
      for (const k of ['total', 'acertos', 'chutes', 'minutos']) d[k] = +d[k];
      if (d.acertos > d.total) return alert('Acertos maior que o total.');
      if (d.chutes > d.acertos) return alert('Chutes maior que os acertos.');
      await inserir('baterias', d);
      // teve erro ou chute consciente: continua aqui para cadastrar as questões para revisão
      if (d.acertos < d.total || d.chutes) {
        alvo = d.node_id; desenhar();
        return $('#f-questao').scrollIntoView({ block: 'start' });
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
  const { wiki, q, alt } = b.dataset;
  const no = tudo.nodes.find(x => x.id === temaSel);
  if (wiki === 'aba') { abaWiki = b.dataset.aba; editQ = null; }
  if (wiki === 'editar-q') editQ = +q;
  if (wiki === 'cancelar-q') editQ = null;
  if (wiki === 'editar') editando = true;
  if (wiki === 'cancelar') editando = false;
  if (wiki === 'praticar') praticando = {};
  if (wiki === 'sair') praticando = null;
  if (wiki === 'resp') praticando[q] = +alt;
  if (wiki === 'apagar-q') {
    editQ = null;
    if (!confirm('Apagar esta questão?')) return;
    await atualizar('nodes', temaSel, { questoes: no.questoes.filter((_, i) => i !== +q) });
  }
  if (wiki === 'gravar') {
    b.disabled = true;
    const total = Object.keys(praticando).length;
    const acertos = no.questoes.filter((x, i) => praticando[i] === x.gabarito).length;
    await inserir('baterias', { node_id: no.id, data: hoje(), total, acertos, chutes: 0, minutos: 0 });
    praticando = null;
  }
  desenhar();
});
document.addEventListener('click', e => {
  const b = e.target.closest('[data-assunto]'); if (!b) return;
  fq.assunto = b.dataset.assunto; abaWiki = 'erros'; editQ = null; desenhar();
});
document.addEventListener('input', e => {
  if (e.target.id !== 'busca') return;
  const termo = e.target.value.trim().toLowerCase();
  document.querySelectorAll('.wiki details').forEach(d => {
    if (!d.querySelector('.verbete')) return;
    let achou = false;
    d.querySelectorAll('.verbete').forEach(v => { v.hidden = !v.dataset.busca.includes(termo); achou ||= !v.hidden; });
    d.hidden = !achou; if (termo) d.open = true;
  });
});

document.addEventListener('mousedown', e => { if (e.target.closest('[data-cmd]')) e.preventDefault(); }); // mantém a seleção
document.addEventListener('click', e => {
  const b = e.target.closest('[data-cmd]'); if (!b) return;
  const [cmd, valor] = b.dataset.cmd.split(':');
  $('#editor').focus(); document.execCommand(cmd, false, valor);
});
// ID já cadastrado: puxa a tag e o gabarito. O tema escolhido não muda, porque a questão pode cair em vários
document.addEventListener('change', e => {
  if (e.target.name !== 'ref' || !e.target.closest('#f-questao')) return;
  const form = e.target.form, achadas = repetida(idLimpo(e.target.value));
  if (!achadas?.length) { $('#aviso-erro').innerHTML = ''; return; }
  const { n, q } = achadas.find(x => x.n.id === form.elements.node_id.value) || achadas[0];
  form.elements.assunto.value = q.assunto ? legivel(q.assunto) : '';
  form.elements.formato.value = q.alternativas.length === 2 ? 'ce' : 'multi';
  form.elements[q.alternativas.length === 2 ? 'gabarito_ce' : 'gabarito'].value = String(q.gabarito);
  form.elements.comentario.value = q.comentario || '';
  $('#aviso-erro').innerHTML = `<p class="bad">Questão repetida: já está em ${esc(achadas.map(x => x.n.nome).join(', '))}. Tag e gabarito preenchidos; confira o tópico, escolha o motivo e guarde.</p>`;
});

// o tópico escolhido na bateria vale também para o cadastro do erro
document.addEventListener('change', e => {
  if (e.target.name === 'node_id' && e.target.closest('#f-bateria')) $('#f-questao').elements.node_id.value = alvo = e.target.value;
});
document.addEventListener('change', async e => {
  if (e.target.id !== 'arq-imagem') return;
  await inserirImagens([...e.target.files]); e.target.value = '';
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
