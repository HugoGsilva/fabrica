import { existsSync } from "node:fs";
import { hostname } from "node:os";
import type { Config } from "./equipe.ts";
import { esperaPor, FALHAS, liberado, prDaProva, type Registro } from "./registro.ts";
import { conversa, conversas, limites, type Conversa, type Limite } from "./t3.ts";
import { versao } from "./responder.ts";
import { foraDoAr, type Vigia } from "./vigia.ts";

const HORA = 3_600_000, DIA = 24 * HORA, SEMANA = 7 * DIA;
/** Um PR aberto há mais tempo que isto sai do quadro. */
export const ALCANCE = 30 * DIA;
/** O vigia troca a IA que caiu em cerca de um minuto. Passou disto, ele não está rodando nesta máquina. */
const SOCORRO = HORA / 12;
const RODANDO = ["running", "starting", "queued", "preparing", "waiting"];
const COLUNAS: Record<string, Coluna> = { planejar: "planejar", construir: "construir", verificar: "provar", revisar: "provar", entregar: "provar" };
const ACAO: Record<string, string> = { planejar: "planejando", construir: "construindo", verificar: "verificando", entregar: "entregando" };
const AJUDA: Record<string, string> = { refinar: "refinando o pedido", pesquisar: "lendo o código", contestar: "contestando o plano", construir: "construindo", rotina: "construindo", testar: "testando", revisar: "revisando" };

export type Coluna = "planejar" | "construir" | "provar" | "voce" | "entregue";
type Trabalho = { ia?: string; acao: string };
export type Cartao = {
  id: string; titulo: string; projeto: string; risco?: string; coluna: Coluna;
  /** O que falta, ou como terminou. Com gente trabalhando, quem conta é `trabalho`. */
  frase?: string;
  trabalho: Trabalho[];
  inicio: number; fim?: number; novidade: number;
  naFila?: boolean;
  criterios: { texto: string; provado: boolean; telas?: string[] }[];
  /** Só quando falta o sim: é o que o usuário precisa ler para responder. */
  objetivo?: string;
  /** O que dá para responder no próprio quadro, e a versão do que foi lido. */
  resposta?: { tipo: "sim" | "aceitar"; versao: string };
  conversa?: string; pr?: { numero: number; url: string };
};

/** O estado do PR é o que o T3 acompanha. */
function acharPr(e: Registro, c: Conversa | undefined): { numero: number; url: string; estado?: string } | undefined {
  const { numero: daProva, repo } = prDaProva(e) ?? {}, numero = e.aceito?.pr ?? daProva, doT3 = c?.prs ?? [];
  const conhecido = numero ? doT3.find((p) => p.numero === numero && (!repo || p.repo === repo.toLowerCase())) : e.estado === "pronta" && doT3.length === 1 ? doT3[0] : undefined;
  if (conhecido) return e.aceito ? { ...conhecido, estado: "merged" } : conhecido; // O T3 demora a ver o merge.
  return numero && repo ? { numero, url: `https://github.com/${repo}/pull/${numero}`, estado: e.aceito ? "merged" : e.recusado ? "closed" : undefined } : undefined;
}

function trabalhando(e: Registro, condutora: string | undefined, agora: number): Trabalho[] {
  const chamadas = e.chamadas ?? [], ultima = chamadas.at(-1);
  // Só a revisão registra a resposta. Nas outras, a IA ainda trabalha enquanto a chamada for a última coisa que aconteceu.
  const abertas = chamadas.filter((c) => (c.papel === "revisar" ? !c.respondida : c === ultima && c.quando && e.mexeu - c.quando < 5_000 && agora - c.quando < HORA));
  return [
    ...e.etapas.filter((x) => x.estado === "andando" && ACAO[x.nome]).map((x) => ({ ia: x.ia ?? condutora, acao: ACAO[x.nome]! })),
    ...abertas.map((c) => ({ ia: c.ia, acao: AJUDA[c.papel] ?? c.papel })),
  ];
}

/** Onde a tarefa aparece e por quê. Devolve undefined se ela não precisa mais aparecer. */
export function montarCartao(e: Registro, c: Conversa | undefined, alerta: string | undefined, condutora: string | undefined, agora: number): Cartao | undefined {
  const pr = acharPr(e, c), criterios = e.objetivo?.criterios ?? [];
  const cartao = (coluna: Coluna, frase?: string, trabalho: Trabalho[] = []): Cartao => ({
    id: e.id, titulo: e.titulo, projeto: e.projeto, risco: e.risco, coluna, frase, trabalho, inicio: e.inicio, fim: e.fim, novidade: Math.max(e.mexeu, c?.mexeu ?? 0),
    criterios: criterios.map((x) => ({ texto: x.texto, provado: Boolean(x.prova), telas: x.telas })), conversa: c?.link, pr: pr && { numero: pr.numero, url: pr.url },
  });
  if (e.estado === "andando") {
    const primeira = e.etapas.find((x) => x.estado !== "feita" && x.estado !== "pulada")?.nome ?? "entregar";
    const naFila = e.fila && liberado(e);
    if (naFila && e.fila!.falhas >= FALHAS) return cartao("voce", "A conversa desta tarefa não abriu. Confira se o projeto está registrado no T3, se há espaço em disco, se a máquina alcança o GitHub e se o que ela esperava entrou mesmo na branch principal. Depois peça para pôr a tarefa na fila de novo.");
    const antes = naFila ? esperaPor(e) : undefined;
    if (antes && !antes.estado) return cartao("voce", `Depende de “${antes.titulo}”, que não entrou. Retome aquela, ou peça para pôr esta na fila sem esperar por ela.`);
    // Antes de alguém construir, ela ainda é um plano.
    if (naFila) return { ...cartao(primeira === "construir" ? "planejar" : COLUNAS[primeira]!, antes ? `Na fila. Começa depois de “${antes.titulo}”.` : "Na fila. Começa quando abrir uma vaga."), naFila: true };
    // Sem o T3, vale o registro, enquanto ele for recente.
    const rodando = c ? RODANDO.includes(c.status) && !c.soEsperaCi : agora - e.mexeu < 3 * HORA, espera = e.etapas.find((x) => x.estado === "aguardando");
    if (c?.arquivada && !rodando) return undefined; // O usuário guardou a conversa: desistiu, ou terminou por fora.
    if (alerta) return cartao("voce", alerta);
    if (c?.pendentes) return cartao("voce", "A IA fez uma pergunta na conversa.");
    // Com a conversa rodando, ele já respondeu, e o registro ainda não sabe.
    if (espera && !(c && rodando)) {
      const faltaSim = e.objetivo?.texto && !liberado(e);
      return faltaSim ? { ...cartao("voce", "Falta o seu sim no objetivo."), objetivo: e.objetivo!.texto, resposta: { tipo: "sim", versao: versao(e) } } : cartao("voce", `Falta a sua resposta. ${espera.nota ?? ""}`.trim());
    }
    if (c?.status === "failed" && agora - c.mexeu > SOCORRO) return cartao("voce", "A IA caiu. Abra a conversa e mande uma mensagem, ou troque a IA dela.");
    if (c?.status === "interrupted") return cartao("voce", "A conversa foi interrompida. Mande uma mensagem para ela seguir.");
    return rodando ? cartao(COLUNAS[primeira]!, undefined, trabalhando(e, condutora, agora)) : cartao(COLUNAS[primeira]!, c?.esperaCi ? "Esperando a CI." : "Ninguém trabalhando agora.");
  }
  const idade = agora - (e.fim ?? e.mexeu);
  if (e.estado === "parada" && !e.aceito) return !c?.arquivada && idade < (c ? SEMANA : DIA) ? cartao("voce", `Parou sem terminar. ${e.nota ?? ""}`.trim()) : undefined;
  if (pr?.estado === "open") return { ...cartao("voce", `O PR #${pr.numero} espera o seu ok.`), resposta: { tipo: "aceitar", versao: versao(e, pr.numero) } };
  if (idade > SEMANA) return undefined;
  if (e.aceito) return cartao("entregue", `PR #${e.aceito.pr} aceito${e.aceito.porFora ? "" : " pela fábrica"}`);
  if (pr?.estado === "merged") return cartao("entregue", `PR #${pr.numero} aceito`);
  if (pr?.estado === "closed") return cartao("entregue", `PR #${pr.numero} fechado sem entrar`);
  // Sem saber se o PR entrou, pede para conferir, mas não para sempre.
  return c?.arquivada || idade > DIA ? cartao("entregue", "Entregue") : cartao("voce", pr ? `O PR #${pr.numero} está pronto. Confira se já entrou.` : "Pronta. Falta você conferir.");
}

type Conversas = Record<string, Conversa>;
type Sabe = { conversas: Conversas; sobras: Record<string, Limite> };
/** Com `projeto`, tudo que o quadro conta é só dele, menos quais IAs estão fora. */
export function montarQuadro(registros: Registro[], config: Config | undefined, vigia: Vigia, sabe: Sabe, projeto = "", agora = Date.now()) {
  const ias = Object.entries(config?.ias ?? {}), doProjeto = registros.filter((e) => !projeto || e.projeto === projeto);
  const cartoes = doProjeto.flatMap((e) => {
    const c = e.thread ? sabe.conversas[e.thread] : undefined;
    return montarCartao(e, c, vigia[e.id]?.alerta, ias.find(([, ia]) => ia.provider === c?.provider)?.[0], agora) ?? [];
  });
  const fora = foraDoAr(vigia, sabe.sobras, agora, registros);
  const daSemana = doProjeto.filter((e) => e.estado === "pronta" && e.fim && agora - e.fim < SEMANA), tempos = daSemana.map((e) => e.fim! - e.inicio).sort((a, b) => a - b);
  return {
    maquina: hostname(), cartoes, projetos: [...new Set(registros.map((e) => e.projeto))].sort(),
    equipe: ias.map(([ia, { provider }]) => ({
      ia, sobra: sabe.sobras[provider]?.sobra, volta: sabe.sobras[provider]?.volta, fora: fora.includes(provider),
      fazendo: cartoes.flatMap((c) => c.trabalho.filter((t) => t.ia === ia).map((t) => ({ id: c.id, titulo: c.titulo, acao: t.acao }))),
    })),
    semana: { entregues: daSemana.length, mediana: tempos[Math.floor(tempos.length / 2)], esperas: daSemana.reduce((soma, e) => soma + (e.esperas ?? 0), 0) },
  };
}

/** `avulsas` são conversas arquivadas, ou de outro projeto do T3, que por isso não vêm na consulta do projeto. */
const visto = { porProjeto: {} as Record<string, Conversas>, avulsas: {} as Conversas, sobras: {} as Sabe["sobras"], limitesEm: 0, proxima: 0, lendo: false };
/** Algo acabou de mudar no T3: a próxima volta pergunta já. */
export const perguntarJa = () => { visto.proxima = 0; };
export const saber = (): Sabe => ({ conversas: Object.assign({}, visto.avulsas, ...Object.values(visto.porProjeto)), sobras: visto.sobras });
/** O PR já entrou ou foi fechado: a tarefa não muda mais. */
const acabou = (e: Registro, conhecidas: Conversas) => e.estado === "pronta" && (e.aceito !== undefined || ["merged", "closed"].includes(acharPr(e, conhecidas[e.thread!])?.estado ?? ""));
/** Cada consulta ao T3 leva meio segundo. Ela roda por trás, e a tela mostra o que já se sabe. */
export async function atualizar(registros: Registro[], agora = Date.now()): Promise<void> {
  if (visto.lendo || agora < visto.proxima) return;
  visto.lendo = true;
  try {
    if (agora - visto.limitesEm > 5 * 60_000) {
      const sobras = await limites();
      if (Object.keys(sobras).length) visto.sobras = sobras;
      visto.limitesEm = agora;
    }
    const antes = saber().conversas, abertas = registros.filter((e) => e.thread && !acabou(e, antes));
    // Uma consulta traz todas as conversas do projeto. Se ela falhar, vale o que já se sabia.
    for (const [projeto, lista] of Map.groupBy(abertas, (e) => e.projeto)) {
      const pasta = lista.find((e) => e.pasta && existsSync(e.pasta))?.pasta, achadas = pasta ? await conversas(pasta) : {};
      if (Object.keys(achadas).length) visto.porProjeto[projeto] = achadas;
    }
    for (const { thread = "", projeto } of abertas) {
      if (visto.porProjeto[projeto]?.[thread]) continue;
      const c = await conversa(thread);
      if (c) visto.avulsas[thread] = c;
    }
  } finally {
    // Com muitos projetos, a volta demora mais, e por isso acontece menos.
    visto.proxima = Date.now() + Math.max(15_000, 10 * (Date.now() - agora));
    visto.lendo = false;
  }
}
