import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { escolher, lerConfig, maior, RISCOS, riscoMinimo, type Risco } from "./equipe.ts";
import { ciVerde, confirmarMerge, liberar } from "./integracao.ts";
import { basePadrao, chaveDoProjeto, destino, detectar, git, gravarPerfil, lerPerfil, LIMITES, loginPublico, permissao, type Limite, type Permissao } from "./projeto.ts";

export { ciVerde };

const ETAPAS = ["planejar", "construir", "verificar", "revisar", "entregar"];
const ESTADOS = ["andando", "aguardando", "feita", "falhou", "pulada"];
const PORTA = Number(process.env["FABRICA_PORTA"] ?? 4870);
const PASTA = process.env["FABRICA_PASTA"] ?? join(homedir(), ".fabrica");
const OCIOSO_MS = 30 * 60_000;
/** Repositório que recebe os atritos. Com FABRICA_REPO vazio, eles ficam só nesta máquina. */
const REPOSITORIO = process.env["FABRICA_REPO"] ?? "HugoGsilva/fabrica";

type Etapa = { nome: string; estado: string; ia?: string; modelo?: string; nota?: string; inicio?: number; fim?: number };
type Prova = { comando: string; codigo: number; saida: string; ms: number; quando: number; pegaBug?: string; commit?: string };
type Achado = { id: number; tipo: string; texto: string; local?: string; estado: string };
type Objetivo = { texto: string; criterios: { texto: string; prova?: string; commit?: string }[]; confirmado: boolean; contestado?: string; claro?: boolean };
type Chamada = { papel: string; etapa: string; ia: string; modelo: string; esforco: string; commit?: string };
type Conferido = { pasta: string; base: string; motivo: string };
type Atrito = { chave: string; texto: string; sugestao?: string; enviado?: boolean };
export type Execucao = {
  id: string; titulo: string; projeto: string; inicio: number; fim?: number;
  estado: string; nota?: string; etapas: Etapa[]; provas: Prova[]; achados: Achado[]; atritos?: Atrito[];
  objetivo?: Objetivo;
  /** Sem risco, a execução é de uma versão antiga e fica isenta das travas que dependem dele. */
  risco?: Risco; motivoRisco?: string; conferido?: Conferido; semTeste?: string;
  chamadas?: Chamada[]; disponiveis?: string[];
  /** Quantas vezes o trabalho parou esperando o usuário. */
  esperas?: number;
  interrupcoes?: { etapa: string; motivo: string; inicio: number; fim?: number }[];
  acesso?: "adiado" | "solicitado" | "pronto";
  teste?: { prova: string; commit?: string };
  entrega?: {
    pasta: string; limite: Limite; destino: Limite; permissao?: Permissao;
    liberado?: { pr: number; commit: string; base: string };
    merge?: string;
    publicacao?: { versao: string; prova: string; monitoramento: string };
  };
  /** Defeitos que só apareceram depois da entrega. */
  escaparam?: string[];
  /** Por que uma checagem local que falhou não conta, com a CI verde no mesmo commit. */
  ciCobre?: string;
  /** Por que o commit feito depois da última revisão não precisa ser relido. */
  semReleitura?: string;
};

/** A clareza do pedido não é uma confirmação humana nem uma autorização de merge. */
const liberado = (e: Execucao) => !e.objetivo || e.objetivo.confirmado || (e.objetivo.texto !== "" &&
  (e.risco === "baixo" || (e.risco === "normal" && e.objetivo.claro)));
const construtoras = (e: Execucao) => [...new Set([
  e.etapas.find((x) => x.nome === "construir")?.ia,
  ...(e.chamadas ?? []).filter((c) => c.etapa === "construir").map((c) => c.ia),
].filter((ia) => ia !== undefined))];
/** O commit em que o trabalho está, para uma prova antiga não valer para código novo. */
const commitAtual = (e: Execucao) => (e.conferido ? git(e.conferido.pasta, "rev-parse", "HEAD") : undefined);
const coordenadora = (e: Execucao) => e.etapas.find((x) => x.nome === "planejar")?.ia;

function esperar(e: Execucao, etapa: Etapa, motivo = "objetivo"): void {
  if (etapa.estado !== "aguardando") {
    e.esperas = (e.esperas ?? 0) + 1;
    e.interrupcoes?.push({ etapa: etapa.nome, motivo: ocultar(motivo), inicio: Date.now() });
  }
  etapa.estado = "aguardando";
}

function retomar(e: Execucao, etapa: Etapa): void {
  const pausa = e.interrupcoes?.find((x) => x.etapa === etapa.nome && !x.fim);
  if (pausa) pausa.fim = Date.now();
}

/** Compara a mudança real com o risco declarado. O risco só sobe. */
function conferir(e: Execucao, pasta: string, base: string): void {
  if (git(pasta, "rev-parse", "--git-dir") === undefined) {
    e.conferido = { pasta, base, motivo: "sem git para medir a mudança" };
    e.risco = maior(e.risco ?? "normal", "normal");
    return;
  }
  const saida = git(pasta, "diff", "--numstat", "--no-renames", `${base}...HEAD`);
  if (saida === undefined) throw new Error(`Não consegui comparar com ${base}. Informe --base com a branch de origem.`);
  if (!saida) throw new Error(`Nenhuma mudança commitada em relação a ${base}.`);
  const mudancas = saida.split("\n").map((linha) => {
    const [mais, menos, ...nome] = linha.split("\t");
    return { arquivo: nome.join("\t"), linhas: (Number(mais) || 0) + (Number(menos) || 0) };
  });
  const { risco, motivo } = riscoMinimo(mudancas, lerPerfil(PASTA, pasta)?.sensiveis);
  e.conferido = { pasta, base, motivo };
  if (maior(e.risco ?? "normal", risco) !== e.risco) Object.assign(e, { risco, motivoRisco: motivo });
}

function um<T extends string>(valor: string | undefined, validos: readonly T[], nome: string): T {
  const achou = validos.find((v) => v === valor);
  if (!achou) throw new Error(`${nome} inválido: ${valor ?? "(vazio)"}. Use: ${validos.join(", ")}`);
  return achou;
}

function arquivo(id: string): string {
  if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error(`ID inválido: ${id}`);
  return join(PASTA, `${id}.json`);
}
const ler = (id: string): Execucao => JSON.parse(readFileSync(arquivo(id), "utf8"));
/** Da mais nova para a mais antiga. A pasta também guarda arquivos pessoais, que não são execuções. */
const todas = (): Execucao[] => (existsSync(PASTA) ? readdirSync(PASTA) : []).filter((f) => /^[a-z0-9]{8}-[a-z0-9]{1,4}\.json$/.test(f))
  .map((f) => ler(basename(f, ".json"))).sort((a, b) => b.inicio - a.inicio);
function gravar(e: Execucao): void {
  mkdirSync(PASTA, { recursive: true });
  const temporario = `${arquivo(e.id)}.tmp`;
  writeFileSync(temporario, JSON.stringify(e));
  renameSync(temporario, arquivo(e.id));
}

/** Esconde os formatos mais comuns de credencial. Não substitui o cuidado de não imprimi-las. */
export function ocultar(texto: string): string {
  return texto
    .replace(/((?:set-cookie|cookie|authorization)\s*:(?!\s*(?:bearer|basic)\s)\s*)[^\r\n]+/gi, "$1***")
    .replace(/(https?:\/\/)[^\s/]+@/gi, "$1***@")
    .replace(/\b(sk-|ghp_|gho_|ghs_|github_pat_|xox[abp]-|AKIA|AIza)[\w-]{8,}/g, "$1***")
    .replace(/\b(bearer|basic)\s+[\w.~+/-]{8,}=*/gi, "$1 ***")
    .replace(/((?:senha|password|secret|token|api_?key)["']?\s*[=:]\s*["']?)[^\s"']{6,}/gi, "$1***");
}

/** Tira o que costuma identificar o projeto ou a pessoa. Não substitui a leitura do texto antes de publicar. */
export function anonimizar(texto: string, projeto: string): string {
  let limpo = ocultar(texto)
    .replace(/\bhttps?:\/\/\S+/gi, "<link>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/\b[a-z]:[\\/][^\n"'`]*/gi, "<caminho>")
    .replace(/(^|[\s"'`(])~?(?:\/[\w.@-]+){2,}\/?/g, "$1<caminho>")
    .replace(/\b(?:[\w.@-]+\/)+[\w.-]+\.[a-z]{1,5}\b(?::\d+)?/gi, "<arquivo>")
    .replace(/#\d+/g, "#N")
    .replace(/\b[0-9a-f]{7,40}\b/g, "<commit>");
  for (const [nome, troca] of [[projeto, "<projeto>"], [userInfo().username, "<usuário>"]] as const) {
    if (nome.length > 2) limpo = limpo.replace(new RegExp(nome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), troca);
  }
  return limpo;
}

export function relato(e: Execucao, a: Atrito): { titulo: string; corpo: string } {
  const ias = e.etapas.filter((x) => x.ia).map((x) => `${x.nome}: ${x.ia}`).join(", ");
  const falhas = e.provas.filter((p) => p.codigo !== 0).length;
  const descartados = e.achados.filter((x) => x.estado === "descartado").length;
  return {
    titulo: `[atrito] ${a.chave}`,
    corpo: [
      `**O que aconteceu:** ${anonimizar(a.texto, e.projeto)}`,
      `**Sugestão:** ${a.sugestao ? anonimizar(a.sugestao, e.projeto) : "nenhuma"}`,
      `**Contexto:** ${process.platform}; ${ias || "sem IA registrada"}; resultado ${e.estado}; `
        + `${falhas} de ${e.provas.length} provas falharam; ${descartados} de ${e.achados.length} achados descartados`,
    ].join("\n\n"),
  };
}

function gh(args: string[], entrada?: string, pasta?: string): string {
  const r = spawnSync("gh", args, { encoding: "utf8", input: entrada, cwd: pasta, windowsHide: true });
  if (r.status !== 0) throw new Error(`gh falhou: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout.trim();
}

/** Problema repetido vira comentário na mesma issue, e assim mostra quantas vezes aconteceu. */
function enviar(titulo: string, corpo: string): string {
  const busca = gh(["issue", "list", "--repo", REPOSITORIO, "--state", "open", "--limit", "50", "--search", `"${titulo}" in:title`, "--json", "number,title"]);
  const igual = (JSON.parse(busca) as { number: number; title: string }[]).find((i) => i.title === titulo);
  return igual
    ? gh(["issue", "comment", String(igual.number), "--repo", REPOSITORIO, "--body-file", "-"], corpo)
    : gh(["issue", "create", "--repo", REPOSITORIO, "--title", titulo, "--body-file", "-"], corpo);
}

/** Última prova de cada comando que falhou, separando as locais que a CI cobre. Falha lida do GitHub nunca é coberta. */
function falhas(e: Execucao): { abertas: string[]; cobertas: string[] } {
  const ultimas = [...new Map(e.provas.map((p) => [p.comando, p])).values()].filter((p) => p.codigo !== 0);
  const coberta = (p: Prova) => e.ciCobre !== undefined && p.pegaBug === undefined && !/\bgh\b/i.test(p.comando);
  const { abertas = [], cobertas = [] } = Object.groupBy(ultimas, (p) => (coberta(p) ? "cobertas" : "abertas"));
  return { abertas: abertas.map((p) => p.comando), cobertas: cobertas.map((p) => p.comando) };
}
/** Pergunta ao GitHub, porque um comando registrado pode ter olhado outro PR ou outro commit. */
function exigirCiVerde(e: Execucao): void {
  const atual = commitAtual(e);
  if (!atual) throw new Error("--ci-cobre precisa da mudança medida: use `conferir`.");
  const pr = JSON.parse(gh(["pr", "view", "--json", "headRefOid,statusCheckRollup"], undefined, e.conferido!.pasta));
  if (!ciVerde(pr, atual)) throw new Error(`--ci-cobre recusado: a CI do PR não está verde no commit ${atual}.`);
}
/** O commit que a última revisora leu, se já houve outro depois dele. */
function revisaoAntiga(e: Execucao): { commit?: string } | undefined {
  const atual = commitAtual(e), ultima = e.chamadas?.findLast((c) => c.papel === "revisar");
  return atual && ultima && ultima.commit !== atual ? { commit: ultima.commit } : undefined;
}

/** Motivos que impedem encerrar como pronta. */
export function pendencias(e: Execucao): string[] {
  const falta: string[] = [];
  const abertos = e.achados.filter((a) => a.tipo === "bloqueante" && a.estado === "aberto").length;
  if (abertos) falta.push(`${abertos} bloqueante(s) em aberto`);
  if (!liberado(e)) falta.push("objetivo sem o sim do usuário");
  if (e.acesso && e.acesso !== "pronto") falta.push("acesso pendente para o teste final");
  e.objetivo?.criterios.forEach((c, i) => { if (!c.prova) falta.push(`critério ${i + 1} sem prova: ${c.texto}`); });
  if (!e.provas.length) falta.push("nenhuma prova registrada");
  for (const comando of falhas(e).abertas) falta.push(`prova falhando: ${comando}`);
  for (const etapa of e.etapas.filter((x) => x.nome !== "entregar")) {
    if (etapa.estado !== "feita" && etapa.estado !== "pulada") falta.push(`etapa pendente: ${etapa.nome}`);
  }
  if (!e.risco) return falta;
  if (!e.conferido) falta.push("tamanho da mudança não conferido: use `conferir`");
  const atual = commitAtual(e);
  if (e.entrega && (!e.teste || e.teste.commit !== atual)) {
    falta.push("teste final sem prova na versão atual");
  }
  const normais = e.provas.filter((p) => p.pegaBug === undefined && p.codigo === 0);
  if (!normais.length) falta.push("nenhuma prova passando com a mudança pronta");
  else if (atual && !normais.some((p) => p.commit === atual)) falta.push("as provas são de antes do último commit: rode de novo");
  if (e.risco !== "baixo" && !e.semTeste && !e.provas.some((p) => p.pegaBug && p.codigo === 0)) {
    falta.push("nenhum teste provou que falha sem a mudança: use `rodar ID --pega-bug`, ou `--sem-teste` com o motivo");
  }
  const revisar = e.etapas.find((x) => x.nome === "revisar")!;
  const revisoras = new Set((e.chamadas ?? []).filter((c) => c.papel === "revisar").map((c) => c.ia));
  const config = lerConfig(PASTA);
  const possiveis = config.papeis["revisar"]!.opcoes.filter((o) => !construtoras(e).includes(o.ia) && (e.disponiveis ?? []).includes(config.ias[o.ia]!.provider)).length;
  const pedidas = Math.min(e.risco === "alto" ? 2 : 1, Math.max(possiveis, 1));
  if (revisar.estado === "pulada" && possiveis) falta.push("revisão pulada com outra IA disponível: use `chamar ID revisar`");
  if (revisar.estado === "feita" && revisoras.size < pedidas) falta.push(`risco ${e.risco} pede ${pedidas} IA(s) revisando, e ${revisoras.size} foi chamada: use \`chamar ID revisar\``);
  const antiga = revisaoAntiga(e);
  if (e.risco !== "baixo" && revisar.estado === "feita" && antiga && !e.semReleitura) {
    falta.push(`o último commit não foi lido por outra IA: use \`chamar ID revisar\` só para a diferença (git diff ${antiga.commit ?? "<commit revisado>"}..HEAD), ou \`--sem-releitura\` com o motivo`);
  }
  return falta;
}

/** Mostra se a fábrica está funcionando: quanto ela chama o usuário, o que barra e o que deixa passar. */
export function medir(execucoes: Execucao[]): string {
  const soma = (lista: Execucao[], conta: (e: Execucao) => number) => lista.reduce((total, e) => total + conta(e), 0);
  const linhas: string[] = [];
  for (const [projeto, lista] of Map.groupBy(execucoes, (e) => e.projeto)) {
    const fechadas = lista.filter((e) => e.fim), prontas = lista.filter((e) => e.estado === "pronta");
    const medidas = lista.filter((e) => e.esperas !== undefined); // As antigas não contavam.
    const pausas = lista.flatMap((e) => e.interrupcoes ?? []);
    const atritos = lista.flatMap((e) => e.atritos ?? []);
    const minutos = Math.round(pausas.reduce((s, p) => s + ((p.fim ?? Date.now()) - p.inicio), 0) / 60_000);
    const tempos = prontas.map((e) => (e.fim! - e.inicio) / 60_000).sort((a, b) => a - b);
    const bloqueantes = lista.flatMap((e) => e.achados).filter((a) => a.tipo === "bloqueante");
    const falsos = bloqueantes.filter((a) => a.estado === "descartado").length;
    const porIa = Object.entries(Object.groupBy(lista.flatMap((e) => e.chamadas ?? []), (c) => c.ia)).map(([ia, c]) => `${ia} ${c!.length}`);
    linhas.push(
      `${projeto}: ${prontas.length} de ${fechadas.length} encerradas ficaram prontas`,
      `  paradas esperando você: ${soma(medidas, (e) => e.esperas ?? 0)} em ${medidas.length} tarefa(s)`,
      ...(pausas.length ? [`  espera registrada: ${minutos} min (${pausas.map((p) => p.motivo).join(", ")})`] : []),
      `  aprovações repetidas: ${atritos.filter((a) => a.chave === "aprovacao-repetida").length}; testes repassados: ${atritos.filter((a) => a.chave === "teste-repassado").length}`,
      `  tempo até ficar pronta (mediana): ${tempos.length ? `${Math.round(tempos[Math.floor(tempos.length / 2)]!)} min` : "sem dados"}`,
      `  bloqueios reais da revisão: ${bloqueantes.length - falsos}; falsos: ${falsos}`,
      `  escaparam depois da entrega: ${soma(lista, (e) => e.escaparam?.length ?? 0)}`,
      `  outras IAs chamadas: ${porIa.join(", ") || "nenhuma"}`,
      ...lista.slice(0, 10).map((e) => `    ${e.id}  ${e.estado}  ${e.titulo}`),
    );
  }
  return linhas.join("\n") || "Nenhuma execução registrada.";
}

export function criarServidor(): Server {
  // Lido a cada acesso: depois de atualizar a skill, o painel já aberto mostra a tela nova.
  const tela = (...partes: string[]) => readFileSync(join(import.meta.dirname, ...partes));
  return createServer((req, res) => {
    const responder = (codigo: number, tipo: string, corpo: string | Buffer) => {
      res.writeHead(codigo, {
        "content-type": `${tipo}; charset=utf-8`, "cache-control": "no-store", "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; font-src 'self'",
      });
      res.end(corpo);
    };
    // Recusa outros hosts para que um site qualquer não leia o painel por DNS rebinding.
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? "") || req.method !== "GET") return responder(403, "text/plain", "recusado");
    const caminho = new URL(req.url ?? "/", "http://localhost").pathname;
    try {
      if (caminho === "/") return responder(200, "text/html", tela("painel.html"));
      if (caminho === "/fonte.woff2") return responder(200, "font/woff2", tela("fonte", "archivo.woff2"));
      if (caminho === "/api/execucoes") {
        const lista = todas().slice(0, 20).map(({ id, titulo, estado }) => ({ id, titulo, estado }));
        return responder(200, "application/json", JSON.stringify(lista));
      }
      const id = /^\/api\/execucoes\/([^/]+)$/.exec(caminho)?.[1];
      if (id) return responder(200, "application/json", JSON.stringify(ler(id)));
    } catch {
      // Execução inexistente ou ilegível: cai no 404 abaixo.
    }
    return responder(404, "text/plain", "não encontrado");
  });
}

/** Devolve as aspas que o shell tirou, para o argumento chegar inteiro ao comando. */
function citar(arg: string): string {
  if (/^[\w@+=:,./-]+$/.test(arg)) return arg;
  if (process.platform !== "win32") return `'${arg.replaceAll("'", "'\\''")}'`;
  const variavel = /%([^%]+)%/.exec(arg)?.[1];
  if (variavel && process.env[variavel] !== undefined) throw new Error(`O Windows trocaria %${variavel}% pelo valor da variável. Passe o comando inteiro entre aspas ou evite esse texto.`);
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

async function noAr(): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${PORTA}/`, { signal: AbortSignal.timeout(800) });
    return (await r.text()).includes('name="fabrica-painel"');
  } catch {
    return false;
  }
}

async function garantirServidor(): Promise<boolean> {
  if (!PORTA) return false; // FABRICA_PORTA=0 desliga o painel.
  if (await noAr()) return true;
  spawn(process.execPath, [import.meta.filename, "servidor"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (await noAr()) return true;
  }
  return false;
}

export async function principal(argv: string[], consultar = gh): Promise<void> {
  const corte = argv.indexOf("--");
  const { values: v, positionals } = parseArgs({
    args: corte < 0 ? argv : argv.slice(0, corte),
    allowPositionals: true,
    options: {
      titulo: { type: "string" }, projeto: { type: "string" }, ia: { type: "string" }, modelo: { type: "string" },
      nota: { type: "string" }, tipo: { type: "string" }, texto: { type: "string" }, local: { type: "string" },
      id: { type: "string" }, estado: { type: "string" }, chave: { type: "string" }, sugestao: { type: "string" },
      "sem-atrito": { type: "boolean" }, enviar: { type: "boolean" }, confirmado: { type: "boolean" },
      criterio: { type: "string", multiple: true }, contestado: { type: "string" }, prova: { type: "string" },
      risco: { type: "string" }, motivo: { type: "string" }, disponiveis: { type: "string" }, sem: { type: "string" }, esforco: { type: "string" },
      pasta: { type: "string" }, base: { type: "string" }, "pega-bug": { type: "string" }, "sem-teste": { type: "string" },
      "sem-releitura": { type: "string" }, "ci-cobre": { type: "string" },
      ambiente: { type: "string", multiple: true }, sensivel: { type: "string", multiple: true }, observacao: { type: "string", multiple: true },
      login: { type: "string" }, claro: { type: "boolean" }, piloto: { type: "boolean" }, limite: { type: "string" },
      autonomia: { type: "string" }, autorizado: { type: "boolean" }, deploy: { type: "string" }, check: { type: "string", multiple: true },
      pr: { type: "string" }, versao: { type: "string" }, esperada: { type: "string" }, monitoramento: { type: "string" },
    },
  });
  const [acao, id = "", terceiro, quarto] = positionals;
  const agora = Date.now();

  if (acao === "servidor") {
    const servidor = criarServidor();
    let relogio = setTimeout(() => process.exit(0), OCIOSO_MS);
    servidor.on("request", () => {
      clearTimeout(relogio);
      relogio = setTimeout(() => process.exit(0), OCIOSO_MS);
    });
    servidor.listen(PORTA, "127.0.0.1");
    return;
  }
  if (acao === "iniciar") {
    if (!v.titulo) throw new Error("Informe --titulo.");
    const e: Execucao = {
      id: `${agora.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      titulo: v.titulo, projeto: basename(resolve(v.projeto ?? ".")), inicio: agora, estado: "andando",
      etapas: ETAPAS.map((nome) => ({ nome, estado: "espera" })), provas: [], achados: [],
      objetivo: { texto: "", criterios: [], confirmado: false }, chamadas: [], esperas: 0,
      interrupcoes: [], entrega: { pasta: resolve(v.projeto ?? "."), limite: um(v.limite ?? "producao", LIMITES, "Limite"), destino: "pr" },
    };
    gravar(e);
    console.log(`ID: ${e.id}`);
    console.log((await garantirServidor()) ? `Painel: http://127.0.0.1:${PORTA}/#${e.id}` : `Painel fora do ar (porta ${PORTA}). O registro continua funcionando.`);
    return;
  }

  if (acao === "medir") {
    const lista = todas();
    console.log(medir(v.piloto ? lista.filter((e) => e.interrupcoes).slice(0, 10) : lista));
    return;
  }
  if (acao === "projeto") {
    const pasta = resolve(id || ".");
    if (v.autonomia && v.autonomia !== "pr" && !v.autorizado) throw new Error("Só grave com autorização explícita para o projeto (--autorizado).");
    const novo = Object.fromEntries(Object.entries({
      ambientes: v.ambiente, sensiveis: v.sensivel, observacoes: v.observacao,
      login: v.login && loginPublico(v.login),
      entrega: v.autonomia && permissao(pasta, um(v.autonomia, LIMITES, "Autonomia"), v.deploy, v.check ?? []),
    }).filter(([, x]) => x));
    if (Object.keys(novo).length) {
      if (ocultar(JSON.stringify(novo)) !== JSON.stringify(novo)) throw new Error("O perfil não guarda segredo. Diga só onde a credencial fica.");
      gravarPerfil(PASTA, pasta, novo);
    }
    const perfil = lerPerfil(PASTA, pasta);
    console.log([`Projeto: ${chaveDoProjeto(pasta)}`, ...detectar(pasta), perfil ? JSON.stringify(perfil, null, 2) : "Sem perfil. Use os ambientes detectados e entregue só o PR."].join("\n"));
    return;
  }

  const acoes = ["limitar", "acesso", "teste", "liberar", "integrado", "publicado", "objetivo", "chamar", "conferir", "escapou", "criterio", "etapa", "rodar", "achado", "atrito", "feedback", "encerrar"] as const;
  const qual = um(acao, acoes, "Comando");
  let e = ler(id);
  if (e.entrega?.merge && !["acesso", "publicado", "etapa", "escapou", "atrito", "feedback", "encerrar", "achado"].includes(qual)) {
    throw new Error("O merge já foi feito. Registre o resultado ou abra uma nova tarefa.");
  }
  if (qual === "limitar") {
    const plano = e.entrega;
    const limite = um(terceiro, ["pr", "merge"], "Limite");
    if (!plano || LIMITES.indexOf(limite) > LIMITES.indexOf(plano.limite)) throw new Error("Só é possível reduzir o limite.");
    plano.limite = limite;
    if (plano.destino !== "pr") plano.destino = destino(plano.pasta, { entrega: plano.permissao }, limite);
    delete plano.liberado;
    console.log(`Entrega prevista: ${plano.destino}`);
  } else if (qual === "acesso") {
    e.acesso = um(terceiro, ["adiado", "solicitado", "pronto"] as const, "Acesso");
    if (e.acesso !== "pronto" && !e.entrega?.merge) delete e.teste;
  } else if (qual === "teste") {
    if (e.acesso && e.acesso !== "pronto") throw new Error("Falta acesso para testar.");
    if (!v.prova?.trim() || !e.conferido) throw new Error("Use conferir e registre o resultado do fluxo com --prova.");
    e.teste = { prova: ocultar(v.prova), commit: commitAtual(e) };
  } else if (qual === "liberar") {
    if (!e.entrega || !e.conferido) throw new Error("Faça o planejamento e use conferir antes de integrar.");
    delete e.entrega.liberado;
    conferir(e, e.conferido.pasta, e.conferido.base);
    if (e.risco === "alto") e.entrega.destino = "pr";
    e.ciCobre = v["ci-cobre"]?.trim() ? ocultar(v["ci-cobre"]) : undefined;
    gravar(e);
    const falta = pendencias(e);
    if (falta.length) throw new Error(falta.join("; "));
    const alvo = liberar(PASTA, e, Number(v.pr), consultar);
    e.entrega.liberado = alvo;
    console.log(JSON.stringify({ repository: e.entrega.permissao!.repositorio, number: alvo.pr, expectedHeadSha: alvo.commit }));
  } else if (qual === "integrado") {
    const merge = confirmarMerge(PASTA, e, consultar);
    e.entrega!.merge = merge;
    console.log(`Merge confirmado: ${merge}. ${e.entrega!.destino === "producao" ? "Confira a publicação." : "Encerre a tarefa."}`);
  } else if (qual === "publicado") {
    if (!e.entrega?.merge || e.entrega.destino !== "producao" || e.estado !== "andando") throw new Error("Sem publicação autorizada após merge confirmado.");
    if (e.acesso && e.acesso !== "pronto") throw new Error("Falta acesso para verificar a publicação.");
    if (!v.versao?.trim() || !v.prova?.trim() || !v.monitoramento?.trim()) throw new Error("Informe --versao, --prova do fluxo no ar e --monitoramento.");
    if (v.versao !== (v.esperada ?? e.entrega.merge)) throw new Error("A versão no ar não é a esperada para este merge.");
    e.entrega.publicacao = { versao: ocultar(v.versao), prova: ocultar(v.prova), monitoramento: ocultar(v.monitoramento) };
  } else if (qual === "objetivo") {
    const planejar = e.etapas.find((x) => x.nome === "planejar")!;
    if (v.confirmado) {
      if (!e.objetivo?.texto) throw new Error("Registre o objetivo antes de confirmar.");
      e.objetivo.confirmado = true;
      retomar(e, planejar);
      Object.assign(planejar, { estado: "feita", inicio: planejar.inicio ?? agora, fim: agora });
    } else {
      if (!v.texto || !v.criterio?.length) throw new Error("Informe --texto e pelo menos um --criterio.");
      if (e.chamadas) {
        if (!v.motivo) throw new Error("Informe --risco baixo|normal|alto e --motivo.");
        Object.assign(e, { risco: um(v.risco, RISCOS, "Risco"), motivoRisco: ocultar(v.motivo) });
      }
      const claro = v.claro && !e.objetivo?.texto && e.risco === "normal" && !!v.contestado?.trim();
      e.objetivo = { texto: ocultar(v.texto), criterios: v.criterio.map((c) => ({ texto: ocultar(c) })), confirmado: false, claro, contestado: v.contestado && ocultar(v.contestado) };
      delete e.teste;
      if (e.entrega) {
        const { pasta, limite } = e.entrega;
        const perfil = lerPerfil(PASTA, pasta);
        e.entrega = { pasta, limite, destino: e.risco === "alto" ? "pr" : destino(pasta, perfil, limite), permissao: perfil?.entrega };
        console.log(`Entrega prevista: ${e.entrega.destino}`);
      }
      Object.assign(planejar, { inicio: planejar.inicio ?? agora, fim: undefined });
      if (liberado(e)) {
        retomar(e, planejar);
        Object.assign(planejar, { estado: "feita", fim: agora });
      } else esperar(e, planejar);
    }
  } else if (qual === "chamar") {
    const config = lerConfig(PASTA);
    if (v.disponiveis) e.disponiveis = v.disponiveis.split(",").map((x) => x.trim()).filter(Boolean);
    if (!e.disponiveis) throw new Error("Informe --disponiveis com os providerInstanceId que orchestrator_capabilities marca com canRunChildTask, separados por vírgula.");
    if (v.sem) {
      const provider = config.ias[v.sem]?.provider;
      if (!provider) throw new Error(`IA desconhecida: ${v.sem}.`);
      e.disponiveis = e.disponiveis.filter((x) => x !== provider);
      // A chamada que falhou não conta como trabalho feito.
      const ultima = (e.chamadas ?? []).findLastIndex((c) => c.ia === v.sem && c.papel === terceiro);
      if (ultima >= 0) e.chamadas!.splice(ultima, 1);
      gravar(e); // Vale mesmo que não sobre ninguém para chamar.
    }
    const papel = terceiro ?? "";
    const planejou = coordenadora(e);
    const impedidas = papel === "revisar" ? construtoras(e) : papel === "construir" ? [...construtoras(e), ...(planejou ? [planejou] : [])] : planejou ? [planejou] : [];
    const escolha = escolher(config, {
      papel, risco: e.risco, ia: v.ia, modelo: v.modelo, esforco: v.esforco, impedidas, disponiveis: e.disponiveis,
      chamadas: (e.chamadas ?? []).filter((c) => c.papel === papel).map((c) => c.ia),
    });
    const { provider, opcaoEsforco } = config.ias[escolha.ia]!;
    const { etapa, prompt } = config.papeis[papel]!;
    (e.chamadas ??= []).push({ papel, etapa, ...escolha, commit: commitAtual(e) });
    // Pedir não é revisar: a etapa só volta a `feita` quando a resposta chegar.
    if (papel === "revisar") {
      const revisar = e.etapas.find((x) => x.nome === "revisar")!;
      Object.assign(revisar, { estado: "andando", ia: escolha.ia, modelo: escolha.modelo, inicio: revisar.inicio ?? agora, fim: undefined });
    }
    console.log(`${papel}: ${escolha.ia} / ${escolha.modelo} / esforço ${escolha.esforco}`);
    console.log(`target: ${JSON.stringify({ providerInstanceId: provider, model: escolha.modelo, options: { [opcaoEsforco]: escolha.esforco } })}`);
    console.log(`instruções: ${join(import.meta.dirname, "prompts", prompt)}`);
  } else if (qual === "conferir") {
    const antes = e.risco;
    conferir(e, resolve(v.pasta ?? "."), v.base ?? basePadrao(resolve(v.pasta ?? ".")));
    if (e.entrega && e.risco === "alto") e.entrega.destino = "pr";
    console.log(`Risco ${e.risco}: ${e.conferido!.motivo}`);
    if (antes && antes !== e.risco) console.log(`Subiu de ${antes}.${liberado(e) ? "" : " Mostre o objetivo ao usuário e espere o sim antes de continuar."}`);
    if (!liberado(e)) esperar(e, e.etapas.find((x) => x.nome === "planejar")!);
  } else if (qual === "escapou") {
    if (!v.texto) throw new Error("Informe --texto: o defeito que apareceu depois da entrega.");
    (e.escaparam ??= []).push(ocultar(v.texto));
  } else if (qual === "criterio") {
    const criterio = e.objetivo?.criterios[Number(terceiro) - 1];
    if (!criterio) throw new Error(`Critério ${terceiro ?? "(vazio)"} não existe.`);
    if (!v.prova?.trim()) throw new Error("Informe --prova: o que mostra que o critério foi atingido.");
    criterio.prova = ocultar(v.prova);
    criterio.commit = commitAtual(e);
  } else if (qual === "etapa") {
    const nome = um(terceiro, ETAPAS, "Etapa");
    const estado = um(quarto, ESTADOS, "Estado");
    const etapa = e.etapas.find((x) => x.nome === nome)!;
    if (nome !== "planejar" && !liberado(e)) throw new Error("O usuário ainda não confirmou o objetivo. Mostre com `objetivo`, espere o sim e registre com `objetivo ID --confirmado`.");
    if (nome === "revisar" && estado === "feita" && e.risco && v.ia && construtoras(e).includes(v.ia)) throw new Error(`${v.ia} construiu, então a revisão precisa ser de outra IA.`);
    const ativa = estado === "andando" || estado === "aguardando";
    if (estado === "aguardando") esperar(e, etapa, v.nota || nome);
    else retomar(e, etapa);
    Object.assign(etapa, { estado, ia: v.ia ?? etapa.ia, modelo: v.modelo ?? etapa.modelo, nota: v.nota ? ocultar(v.nota) : etapa.nota });
    etapa.inicio ??= agora;
    etapa.fim = ativa ? undefined : agora;
  } else if (qual === "rodar") {
    const partes = corte < 0 ? [] : argv.slice(corte + 1);
    const comando = partes.length > 1 ? partes.map(citar).join(" ") : partes[0] ?? "";
    if (!comando) throw new Error("Informe o comando depois de --.");
    const r = spawnSync(comando, { shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const saida = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
    process.stdout.write(saida);
    const teste = v["pega-bug"];
    // Aqui a falha é o resultado esperado, e o log da CI já é de uma execução que falhou.
    const pegou = teste !== undefined && saida.includes(teste) && (r.status !== 0 || /gh run view.*--log-failed/.test(comando));
    const codigo = teste === undefined ? r.status ?? 1 : pegou ? 0 : 1;
    if (teste !== undefined) console.log(pegou ? "\nProvado: o teste falha sem a mudança." : `\nNão provado: era para "${teste}" aparecer falhando.`);
    e = ler(id); // O comando pode ter demorado, e o registro pode ter mudado nesse tempo.
    e.provas.push({ comando: ocultar(comando), codigo, saida: ocultar(saida).slice(-4000), ms: Date.now() - agora, quando: agora, pegaBug: teste, commit: commitAtual(e) });
    process.exitCode = codigo;
  } else if (qual === "achado") {
    if (v.id) {
      const achado = e.achados.find((a) => a.id === Number(v.id));
      if (!achado) throw new Error(`Achado ${v.id} não existe.`);
      achado.estado = um(v.estado, ["aberto", "resolvido", "descartado"], "Estado");
    } else {
      if (!v.texto) throw new Error("Informe --texto.");
      const novo: Achado = {
        id: e.achados.length + 1, tipo: um(v.tipo, ["bloqueante", "slop"], "Tipo"), texto: ocultar(v.texto), local: v.local,
        estado: um(v.estado ?? "aberto", ["aberto", "resolvido", "descartado"], "Estado"),
      };
      e.achados.push(novo);
      console.log(`Achado ${novo.id}`);
    }
  } else if (qual === "atrito") {
    const chave = v.chave ?? "";
    if (!/^[a-z0-9]+(-[a-z0-9]+){1,6}$/.test(chave)) throw new Error("Informe --chave com 2 a 7 palavras em minúsculas, separadas por hífen.");
    if (anonimizar(chave, e.projeto) !== chave) throw new Error("A chave vira título público: tire dela o nome do projeto ou do usuário.");
    if (!v.texto) throw new Error("Informe --texto.");
    (e.atritos ??= []).push({ chave, texto: ocultar(v.texto), sugestao: v.sugestao && ocultar(v.sugestao) });
  } else if (qual === "feedback") {
    const novos = (e.atritos ?? []).filter((a) => !a.enviado);
    if (!novos.length) console.log("Nenhum atrito para enviar.");
    for (const atrito of novos) {
      const { titulo, corpo } = relato(e, atrito);
      console.log(`${titulo}\n\n${corpo}\n`);
      if (!v.enviar) continue;
      if (!REPOSITORIO) throw new Error("Nenhum repositório de feedback configurado. Os atritos continuam guardados nesta máquina.");
      console.log(enviar(titulo, corpo));
      atrito.enviado = true;
      gravar(e); // A cada envio, para uma falha no meio não repetir os anteriores.
    }
  } else {
    const estado = um(terceiro, ["pronta", "parada"], "Resultado");
    for (const nome of ["sem-teste", "sem-releitura", "ci-cobre"] as const) {
      if (v[nome]?.trim() === "") throw new Error(`--${nome} precisa de um motivo.`);
    }
    if (v["sem-teste"]) e.semTeste = ocultar(v["sem-teste"]);
    const falta: string[] = [];
    if (estado === "pronta" && e.entrega?.merge) {
      // A base já contém a mudança. As provas do PR foram conferidas antes do merge.
      if (e.entrega.destino === "producao" && !e.entrega.publicacao) falta.push("falta provar a publicação e o monitoramento");
      if (e.achados.some((a) => a.tipo === "bloqueante" && a.estado === "aberto")) falta.push("bloqueante após o merge");
    } else if (estado === "pronta") {
      e.semReleitura = v["sem-releitura"] && ocultar(v["sem-releitura"]);
      e.ciCobre = v["ci-cobre"] && ocultar(v["ci-cobre"]);
      if (e.conferido && existsSync(e.conferido.pasta)) conferir(e, e.conferido.pasta, e.conferido.base);
      if (e.ciCobre) exigirCiVerde(e);
      falta.push(...pendencias(e));
      if (e.entrega && e.risco === "alto") e.entrega.destino = "pr";
      if (e.entrega && e.entrega.destino !== "pr") falta.push("merge ainda não confirmado");
    }
    if (!e.atritos?.length && !v["sem-atrito"]) falta.push("registre os atritos desta execução ou use --sem-atrito");
    if (falta.length) gravar(e);
    if (falta.length) throw new Error(`Não dá para encerrar: ${falta.join("; ")}.`);
    if (estado === "pronta") {
      const avisos = falhas(e).cobertas.map((comando) => `Falha local coberta pela CI: ${comando} (${e.ciCobre})`);
      if (revisaoAntiga(e)) avisos.push(`Sem releitura do último commit: ${e.semReleitura ?? "risco baixo"}`);
      if (avisos.length) console.log(["Diga na entrega:", ...avisos].join("\n"));
    }
    Object.assign(e, { estado, fim: agora, nota: v.nota ? ocultar(v.nota) : undefined });
    const entregar = e.etapas.find((x) => x.nome === "entregar")!;
    retomar(e, entregar);
    if (estado === "pronta") Object.assign(entregar, { estado: "feita", inicio: entregar.inicio ?? agora, fim: agora });
    for (const x of e.etapas) if (x.estado === "andando" || x.estado === "aguardando") {
      retomar(e, x);
      Object.assign(x, { estado: "parada", fim: agora });
    }
  }
  gravar(e);
  if (PORTA && !(await noAr())) {
    console.error(`Painel fora do ar. Rode em segundo plano, pela sua ferramenta de terminal, e deixe aberto: node "${import.meta.filename}" servidor`);
  }
}

if (import.meta.main) {
  principal(process.argv.slice(2)).catch((erro: unknown) => {
    console.error(erro instanceof Error ? erro.message : erro);
    process.exitCode = 1;
  });
}
