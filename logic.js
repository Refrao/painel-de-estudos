// Regras de estudo (ajuste os números aqui)
const REGRAS = { intervaloInicial: 7, minimo: 3, maximo: 180, diasNuncaVisto: 30 };

const hoje = () => new Date().toLocaleDateString('sv-SE');
const dias = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const somaDias = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);

// taxa = acertos registrados (é o que aparece na tela). dominio desconta o chute consciente e decide a revisão.
const dominio = bs => {
  const t = bs.reduce((s, b) => s + b.total, 0);
  return t ? bs.reduce((s, b) => s + b.acertos - b.chutes, 0) / t : null;
};
const taxa = bs => {
  const t = bs.reduce((s, b) => s + b.total, 0);
  return t ? bs.reduce((s, b) => s + b.acertos, 0) / t : null;
};

function proximoIntervalo(anterior, p) {
  let i;
  if (p >= 0.95) i = anterior * 2;
  else if (p >= 0.85) i = Math.round(anterior * 1.5);
  else if (p > 0.70) i = anterior;
  else i = REGRAS.minimo;
  return Math.min(REGRAS.maximo, Math.max(REGRAS.minimo, i));
}

// O estado é recalculado do histórico: apagar ou lançar bateria antiga não quebra nada.
// Baterias do mesmo dia contam como uma só revisão.
function estado(node, baterias, dataRef = hoje()) {
  const porDia = {};
  baterias.filter(b => b.node_id === node.id).forEach(b => (porDia[b.data] ||= []).push(b));
  const datas = Object.keys(porDia).sort();
  let intervalo = REGRAS.intervaloInicial;
  datas.forEach(d => intervalo = proximoIntervalo(intervalo, dominio(porDia[d])));
  const ultima = datas.at(-1) || null;
  const recente = ultima ? taxa(datas.slice(-3).flatMap(d => porDia[d])) : null;
  const atual = ultima ? taxa(porDia[ultima]) : null;
  const erro = ultima ? Math.max(0.05, 1 - dominio(porDia[ultima])) : 1;
  const desde = ultima ? Math.max(1, dias(ultima, dataRef)) : REGRAS.diasNuncaVisto;
  const proxima = ultima ? somaDias(ultima, intervalo) : null;
  return {
    ultima, proxima, intervalo, atual, recente,
    score: node.peso * erro * desde,
    vencida: !!proxima && proxima <= dataRef
  };
}

// Revisão de cada questão do caderno: errou 1ª vez = 7 dias; errou de novo = 3; acertou ao refazer = dobra.
function proximaQuestao(q) {
  if (q.dominado) return null; // saiu da fila de revisão
  const ev = [...(q.datas || []).map(d => ({ d, ok: false })), ...(q.revisoes || [])]
    .sort((a, b) => a.d.localeCompare(b.d));
  if (!ev.length) return null;
  let i = 0;
  ev.forEach(e => i = e.duvida ? i || REGRAS.intervaloInicial : !i ? (e.ok ? 14 : REGRAS.intervaloInicial) : e.ok ? Math.min(REGRAS.maximo, i * 2) : REGRAS.minimo);
  return somaDias(ev.at(-1).d, i);
}

// Fila: 1º revisões vencidas, 2º maior score
const ordenarFila = itens =>
  [...itens].sort((a, b) => (b.st.vencida - a.st.vencida) || (b.st.score - a.st.score));

if (typeof module !== 'undefined') module.exports = { proximoIntervalo, estado, ordenarFila, taxa, somaDias, proximaQuestao };
