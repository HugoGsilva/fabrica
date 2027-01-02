import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { escolher, lerConfig, maior, RISCOS, riscoMinimo, type Risco } from "./equipe.ts";
import { basePadrao, chaveDoProjeto, detectar, git, lerPerfil, limiteDeAceite, LIMITES, mudarPerfil, nomeDoProjeto, repositorio, type Limite, type Perfil } from "./projeto.ts";
import { limites } from "./t3.ts";
import { anonimizar, ocultar } from "./texto.ts";
import { pegarVez } from "./vez.ts";
import { foraDoAr, lerVigia, vigiar } from "./vigia.ts";

export { anonimizar, ocultar };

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
type Objetivo = { texto: string; criterios: { texto: string; prova?: string; commit?: string }[]; confirmado: boolean; contestado?: string };
type Chamada = { papel: string; etapa: string; ia: string; modelo: string; esforco: string; commit?: string; respondida?: boolean };
type Conferido = { pasta: string; base: string; motivo: string };
type Atrito = { chave: string; texto: string; sugestao?: string; enviado?: boolean };
export type Execucao = {
  id: string; titulo: string; projeto: string; inicio: number; fim?: number;
  estado: string; nota?: string; etapas: Etapa[]; provas: Prova[]; achados: Achado[]; atritos?: Atrito[];
  /** Pasta em que a tarefa começou, e a conversa do T3 que a conduz. É por ela que o vigia socorre a tarefa. */
  pasta?: string; thread?: string;
  objetivo?: Objetivo;
  /** O texto do usuário e a versão refinada, que é a que os agentes recebem. Nulo enquanto falta refinar. */
  pedido?: { original: string; texto: string; semAgente?: string } | null;
  /** Sem risco, a execução é de uma versão antiga e fica isenta das travas que dependem dele. */
  risco?: Risco; motivoRisco?: string; conferido?: Conferido; semTeste?: string;
  chamadas?: Chamada[]; disponiveis?: string[];
  /** Toda IA que mexeu no código, mesmo que tenha caído no meio. Nenhuma delas revisa. */
  construiram?: string[];
  /** Provedores que falharam nesta tarefa. Ficam de fora até o fim, a não ser que sejam pedidos com `--ia`. */
  cairam?: string[];
  /** Quantas vezes o trabalho parou esperando o usuário. */
  esperas?: number;
  /** Defeitos que só apareceram depois da entrega. */
  escaparam?: string[];
  /** Por que uma checagem local que falhou não conta, com a CI verde no mesmo commit. */
  ciCobre?: string;
  /** Por que o commit feito depois da última revisão não precisa ser relido. */
  semReleitura?: string;
  /** O merge feito pela própria fábrica, com o aceite automático do projeto. */
  aceito?: { pr: number; commit: string; quando: number };
};

/** Risco baixo segue sem esperar o sim: só é publicado pelo usuário ou pelo aceite automático que ele ligou. */
const liberado = (e: Execucao) => !e.objetivo || e.objetivo.confirmado || (e.risco === "baixo" && e.objetivo.texto !== "");
const construtoras = (e: Execucao) => [...new Set([
  ...(e.construiram ?? []),
  e.etapas.find((x) => x.nome === "construir")?.ia,
  ...(e.chamadas ?? []).filter((c) => c.etapa === "construir").map((c) => c.ia),
].filter((ia) => ia !== undefined))];
/** O commit em que o trabalho está, para uma prova antiga não valer para código novo. */
const commitAtual = (e: Execucao) => (e.conferido ? git(e.conferido.pasta, "rev-parse", "HEAD") : undefined);
/** Números dos critérios cuja prova não é do commit atual, ou não dá para conferir porque a pasta sumiu. */
const vencidos = (e: Execucao, atual = commitAtual(e)) => (e.conferido && e.risco ? e.objetivo?.criterios.flatMap((c, i) => (c.prova && (!atual || c.commit !== atual) ? [i + 1] : [])) ?? [] : []);
const coordenadora = (e: Execucao) => e.etapas.find((x) => x.nome === "planejar")?.ia;

function esperar(e: Execucao, etapa: Etapa): void {
  if (etapa.estado !== "aguardando") e.esperas = (e.esperas ?? 0) + 1;
  etapa.estado = "aguardando";
}

/** Compara a mudança real com o risco declarado. O risco só sobe. */
function conferir(e: Execucao, pasta: string, base: string): void {
  if (git(pasta, "rev-parse", "--git-dir") === undefined) {
    e.conferido = { pasta, base, motivo: "sem git para medir a mudança" };
    e.risco = maior(e.risco ?? "normal", "normal");
    return;
  }
  const { risco, motivo } = medida(pasta, base, "HEAD");
  e.conferido = { pasta, base, motivo };
  subir(e, risco, motivo);
}
function subir(e: Execucao, risco: Risco, motivo: string): void {
  if (maior(e.risco ?? "normal", risco) !== e.risco) Object.assign(e, { risco, motivoRisco: motivo });
}
function medida(pasta: string, base: string, ponta: string): { risco: Risco; motivo: string } {
  // Com -z, o nome com acento chega inteiro. Sem ele, o git o escapa e a área sensível não é reconhecida.
  const saida = git(pasta, "diff", "--numstat", "--no-renames", "-z", `${base}...${ponta}`);
  if (saida === undefined) throw new Error(`Não consegui comparar com ${base}. Informe --base com a branch de origem.`);
  if (!saida) throw new Error(`Nenhuma mudança commitada em relação a ${base}.`);
  const mudancas = saida.split("\0").filter(Boolean).map((linha) => {
    const [mais, menos, ...nome] = linha.split("\t");
    return { arquivo: nome.join("\t"), linhas: (Number(mais) || 0) + (Number(menos) || 0) };
  });
  return riscoMinimo(mudancas, lerPerfil(PASTA, pasta)?.sensiveis);
}

const exigirRefino = (e: Execucao) => {
  if (e.pedido === null) throw new Error("O pedido ainda está cru. Chame `refinar` e registre com `pedido ID --original --texto`.");
};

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
  const simulado = process.env["FABRICA_GH"]; // Os testes trocam o gh por um script, para nunca falar com o GitHub.
  const r = spawnSync(simulado ? process.execPath : "gh", simulado ? [simulado, ...args] : args, { encoding: "utf8", input: entrada, cwd: pasta, windowsHide: true });
  if (r.status !== 0) throw new Error(`gh falhou: ${(r.stderr || r.error?.message || r.stdout || "").trim()}`);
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
type Checagem = { name?: string; context?: string; workflowName?: string; detailsUrl?: string; startedAt?: string; conclusion?: string; state?: string };
type PrNoGitHub = { headRefOid: string; statusCheckRollup: Checagem[] };
/** A última execução de cada checagem passou, no commit informado. Sem nenhuma que passou, não é verde. */
export function ciVerde(pr: PrNoGitHub, commit: string): boolean {
  const resultado = (c: Checagem) => c.conclusion || c.state;
  // Quem está na fila ainda não tem data e perderia para uma execução antiga.
  if (pr.headRefOid !== commit || pr.statusCheckRollup.some((c) => !resultado(c))) return false;
  const execucao = (c: Checagem) => /\/runs\/(\d+)/.exec(c.detailsUrl ?? "")?.[1];
  // Só uma execução mais nova do mesmo workflow substitui a anterior. Nome igual em outro lugar é outra checagem.
  const grupos = Map.groupBy(pr.statusCheckRollup, (c) => (c.workflowName && execucao(c) ? `${c.workflowName}/${c.name}` : c));
  const resultados = [...grupos.values()].flatMap((grupo) => {
    const nova = grupo.toSorted((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""))[0]!;
    return grupo.filter((c) => execucao(c) === execucao(nova)).map(resultado);
  });
  return resultados.includes("SUCCESS") && resultados.every((r) => r !== undefined && ["SUCCESS", "SKIPPED", "NEUTRAL"].includes(r));
}
type Execucoes = { total_count: number; workflow_runs: { workflow_id: number; event: string; run_number: number; conclusion: string | null }[] };
/** A execução mais nova de cada workflow passou. O resumo do PR só traz o nome, e dois workflows podem ter o mesmo. */
export function workflowsVerdes({ total_count, workflow_runs }: Execucoes): boolean {
  if (!Array.isArray(workflow_runs) || workflow_runs.length !== total_count) return false;
  const grupos = Map.groupBy(workflow_runs, (r) => `${r.workflow_id}/${r.event}`);
  return [...grupos.values()].every((g) => ["success", "skipped", "neutral"].includes(g.toSorted((a, b) => b.run_number - a.run_number)[0]!.conclusion ?? ""));
}
/** Pergunta ao GitHub, porque um comando registrado pode ter olhado outro PR ou outro commit. */
function exigirCiVerde(e: Execucao): void {
  const atual = commitAtual(e);
  if (!atual) throw new Error("--ci-cobre precisa da mudança medida: use `conferir`.");
  const pr: PrNoGitHub = JSON.parse(gh(["pr", "view", "--json", "headRefOid,statusCheckRollup"], undefined, e.conferido!.pasta));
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
  e.objetivo?.criterios.forEach((c, i) => { if (!c.prova) falta.push(`critério ${i + 1} sem prova: ${c.texto}`); });
  if (!e.provas.length) falta.push("nenhuma prova registrada");
  for (const comando of falhas(e).abertas) falta.push(`prova falhando: ${comando}`);
  for (const etapa of e.etapas.filter((x) => x.nome !== "entregar")) {
    if (etapa.estado !== "feita" && etapa.estado !== "pulada") falta.push(`etapa pendente: ${etapa.nome}`);
  }
  if (!e.risco) return falta;
  if (!e.conferido) falta.push("tamanho da mudança não conferido: use `conferir`");
  const atual = commitAtual(e);
  const normais = e.provas.filter((p) => p.pegaBug === undefined && p.codigo === 0);
  if (!normais.length) falta.push("nenhuma prova passando com a mudança pronta");
  else if (atual && !normais.some((p) => p.commit === atual)) falta.push("as provas são de antes do último commit: rode de novo");
  const velhos = vencidos(e, atual);
  if (e.conferido && !atual) falta.push("não encontrei a pasta da mudança: use `conferir` com a pasta atual");
  else if (velhos.length) falta.push(`critério ${velhos.join(", ")} provado em outra versão do código: confira no commit atual e registre de novo com \`criterio\``);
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

type PrAberto = PrNoGitHub & { number: number; title: string; state: string; isDraft: boolean; baseRefName: string; mergeable: string; reviewDecision: string };
const CAMPOS_DO_PR = { number: "number", title: "string", state: "string", isDraft: "boolean", baseRefName: "string", headRefOid: "string", mergeable: "string", reviewDecision: "string", statusCheckRollup: "object" };
/** Campo que falta não pode passar por "nada contra". */
function lerPr(json: string, commit: string | undefined): PrAberto {
  const pr = (JSON.parse(json) as PrAberto[]).find((p) => p.headRefOid === commit) as Record<string, unknown> | undefined;
  if (!pr) throw new Error("Nenhum PR aberto desta branch está no commit atual. Falta dar push?");
  for (const [campo, tipo] of Object.entries(CAMPOS_DO_PR)) {
    if (typeof pr[campo] !== tipo || pr[campo] === null) throw new Error(`Resposta inesperada do GitHub: falta ${campo}.`);
  }
  return pr as PrAberto;
}
/** Motivos que impedem a fábrica de aceitar o PR sozinha. Aqui nenhuma dispensa de revisão vale. */
export function impedimentos(e: Execucao, limite: Limite | undefined, commit: string | undefined, pr: PrAberto): string[] {
  if (!limite || !LIMITES.includes(limite)) return ["o usuário não ligou o aceite automático neste projeto"];
  const falta = pendencias(e);
  if (e.estado !== "pronta") falta.push("a execução não foi encerrada como `pronta`");
  if (!e.risco || maior(e.risco, limite) !== limite) falta.push(`risco ${e.risco ?? "não medido"} precisa do ok do usuário`);
  const construiram = construtoras(e);
  // Chamar não é revisar: vale a revisão respondida, deste commit, por quem não construiu.
  const lida = e.etapas.find((x) => x.nome === "revisar")?.estado === "feita"
    && e.chamadas?.some((c) => c.papel === "revisar" && c.respondida && c.commit === commit && !construiram.includes(c.ia));
  if (!construiram.length) falta.push("falta registrar qual IA construiu: use `etapa ID construir feita --ia`");
  if (!commit || !lida) falta.push("outra IA não revisou o último commit: use `chamar ID revisar`");
  if (pr.state !== "OPEN" || pr.isDraft) falta.push("o PR não está aberto e pronto para merge");
  if (pr.baseRefName !== e.conferido?.base.replace(/^origin\//, "")) falta.push(`o PR vai para ${pr.baseRefName}, e a mudança foi medida contra ${e.conferido?.base}`);
  if (!commit || !ciVerde(pr, commit)) falta.push("a CI do PR não está verde no commit revisado");
  if (pr.mergeable !== "MERGEABLE") falta.push(pr.mergeable === "CONFLICTING" ? "o PR tem conflito" : "o GitHub ainda não disse se dá para juntar: tente de novo");
  if (pr.reviewDecision !== "" && pr.reviewDecision !== "APPROVED") falta.push("o PR espera a revisão de uma pessoa");
  return falta;
}

/** Mostra se a fábrica está funcionando: quanto ela chama o usuário, o que barra e o que deixa passar. */
export function medir(execucoes: Execucao[]): string {
  const soma = (lista: Execucao[], conta: (e: Execucao) => number) => lista.reduce((total, e) => total + conta(e), 0);
  const linhas: string[] = [];
  for (const [projeto, lista] of Map.groupBy(execucoes, (e) => e.projeto)) {
    const fechadas = lista.filter((e) => e.fim), prontas = lista.filter((e) => e.estado === "pronta");
    const medidas = lista.filter((e) => e.esperas !== undefined); // As antigas não contavam.
    const tempos = prontas.map((e) => (e.fim! - e.inicio) / 60_000).sort((a, b) => a - b);
    const bloqueantes = lista.flatMap((e) => e.achados).filter((a) => a.tipo === "bloqueante");
    const falsos = bloqueantes.filter((a) => a.estado === "descartado").length;
    const porIa = Object.entries(Object.groupBy(lista.flatMap((e) => e.chamadas ?? []), (c) => c.ia)).map(([ia, c]) => `${ia} ${c!.length}`);
    linhas.push(
      `${projeto}: ${prontas.length} de ${fechadas.length} encerradas ficaram prontas`,
      `  paradas esperando você: ${soma(medidas, (e) => e.esperas ?? 0)} em ${medidas.length} tarefa(s)`,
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
      if (id) {
        const e = ler(id);
        return responder(200, "application/json", JSON.stringify({ ...e, vencidos: e.estado === "andando" ? vencidos(e) : [] }));
      }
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

function comandoDepois(argv: string[], corte: number): string {
  const partes = corte < 0 ? [] : argv.slice(corte + 1);
  const comando = partes.length > 1 ? partes.map(citar).join(" ") : partes[0] ?? "";
  if (!comando) throw new Error("Informe o comando depois de --.");
  return comando;
}

/** Uma volta por minuto. Um erro não pode derrubar o vigia, que é quem socorre os outros. */
async function vigiarSempre(): Promise<void> {
  for (;;) {
    try {
      const tarefas = todas().map((e) => ({ ...e, mexeu: statSync(arquivo(e.id)).mtimeMs }));
      for (const linha of await vigiar(PASTA, lerConfig(PASTA), tarefas)) console.log(linha);
    } catch (erro) {
      console.error(erro instanceof Error ? erro.message : erro);
    }
    await new Promise((r) => setTimeout(r, 60_000));
  }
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

async function principal(argv: string[]): Promise<void> {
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
      aceitar: { type: "string" }, original: { type: "string" }, "sem-agente": { type: "string" },
      sempre: { type: "boolean" }, pesado: { type: "boolean" },
    },
  });
  const [acao, id = "", terceiro, quarto] = positionals;
  const agora = Date.now();

  if (acao === "servidor") {
    const servidor = criarServidor(), ouvir = () => servidor.listen(PORTA, "127.0.0.1");
    if (v.sempre) {
      // Um painel aberto sob demanda pode estar na porta. Ele fecha sozinho, e até lá o vigia já trabalha.
      servidor.on("error", () => setTimeout(ouvir, 10_000));
      ouvir();
      return vigiarSempre();
    }
    ouvir();
    let relogio = setTimeout(() => process.exit(0), OCIOSO_MS);
    servidor.on("request", () => {
      clearTimeout(relogio);
      relogio = setTimeout(() => process.exit(0), OCIOSO_MS);
    });
    return;
  }
  if (acao === "vez") {
    const comando = comandoDepois(argv, corte), soltar = await pegarVez(comando);
    process.exitCode = spawnSync(comando, { shell: true, stdio: "inherit" }).status ?? 1;
    return soltar();
  }
  if (acao === "iniciar") {
    if (!v.titulo) throw new Error("Informe --titulo.");
    const e: Execucao = {
      id: `${agora.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      titulo: ocultar(v.titulo), projeto: nomeDoProjeto(v.projeto ?? "."), inicio: agora, estado: "andando",
      pasta: resolve(v.projeto ?? "."), thread: process.env["T3CODE_THREAD_ID"],
      etapas: ETAPAS.map((nome) => ({ nome, estado: "espera" })), provas: [], achados: [],
      objetivo: { texto: "", criterios: [], confirmado: false }, pedido: null, chamadas: [], esperas: 0,
    };
    gravar(e);
    console.log(`ID: ${e.id}`);
    console.log((await garantirServidor()) ? `Painel: http://127.0.0.1:${PORTA}/#${e.id}` : `Painel fora do ar (porta ${PORTA}). O registro continua funcionando.`);
    return;
  }

  if (acao === "medir") {
    console.log(medir(todas()));
    return;
  }
  if (acao === "projeto") {
    const pasta = resolve(id || ".");
    const novo: Perfil = Object.fromEntries(Object.entries({ ambientes: v.ambiente, sensiveis: v.sensivel, observacoes: v.observacao }).filter(([, x]) => x));
    const ate = v.aceitar === undefined ? undefined : um(v.aceitar, [...LIMITES, "nao"], "Aceite"), repo = repositorio(pasta);
    if (ate && !repo) throw new Error("O aceite automático só funciona com o projeto no GitHub, com o endereço dele em `origin`.");
    if (Object.values(novo).flat().some((x) => ocultar(String(x)) !== x)) throw new Error("O perfil não guarda segredo. Diga só onde a credencial fica.");
    if (ate || Object.keys(novo).length) mudarPerfil(PASTA, pasta, (atual) => {
      if (!ate || !repo) return novo;
      // O perfil pode ser dividido por dois repositórios de nome parecido: muda só a permissão deste.
      const { [repo]: _, ...outros } = atual.aceitar ?? {};
      return { ...novo, aceitar: ate === "nao" ? outros : { ...outros, [repo]: ate } };
    });
    const perfil = lerPerfil(PASTA, pasta);
    console.log([`Projeto: ${chaveDoProjeto(pasta)}`, ...detectar(pasta), perfil ? JSON.stringify(perfil, null, 2) : "Sem perfil: pergunte ao usuário o que mais existe para testar e grave."].join("\n"));
    return;
  }

  const acoes = ["pedido", "objetivo", "chamar", "conferir", "escapou", "criterio", "etapa", "rodar", "achado", "atrito", "feedback", "encerrar", "aceitar"] as const;
  const qual = um(acao, acoes, "Comando");
  let e = ler(id);
  // Outra conversa pode ter assumido a tarefa. Só quem a conduz usa estes dois comandos.
  if (qual === "etapa" || qual === "objetivo") e.thread = process.env["T3CODE_THREAD_ID"] ?? e.thread;
  if (qual === "pedido") {
    if (!v.original?.trim() || !v.texto?.trim()) throw new Error("Informe --original, com o texto do usuário, e --texto, com a versão refinada.");
    if (!v["sem-agente"]?.trim() && !e.chamadas?.some((c) => c.papel === "refinar")) throw new Error("Nenhum agente refinou este pedido: use `chamar ID refinar`, ou `--sem-agente` com o motivo.");
    e.pedido = { original: ocultar(v.original), texto: ocultar(v.texto), semAgente: v["sem-agente"] && ocultar(v["sem-agente"]) };
  } else if (qual === "objetivo") {
    exigirRefino(e);
    const planejar = e.etapas.find((x) => x.nome === "planejar")!;
    if (v.confirmado) {
      if (!e.objetivo?.texto) throw new Error("Registre o objetivo antes de confirmar.");
      e.objetivo.confirmado = true;
      Object.assign(planejar, { estado: "feita", inicio: planejar.inicio ?? agora, fim: agora });
    } else {
      if (!v.texto || !v.criterio?.length) throw new Error("Informe --texto e pelo menos um --criterio.");
      if (e.chamadas) {
        if (!v.motivo) throw new Error("Informe --risco baixo|normal|alto e --motivo.");
        Object.assign(e, { risco: um(v.risco, RISCOS, "Risco"), motivoRisco: ocultar(v.motivo) });
      }
      e.objetivo = { texto: ocultar(v.texto), criterios: v.criterio.map((c) => ({ texto: ocultar(c) })), confirmado: false, contestado: v.contestado && ocultar(v.contestado) };
      Object.assign(planejar, { inicio: planejar.inicio ?? agora, fim: undefined });
      if (liberado(e)) Object.assign(planejar, { estado: "feita", fim: agora });
      else esperar(e, planejar);
    }
  } else if (qual === "chamar") {
    const config = lerConfig(PASTA);
    if (v.disponiveis) e.disponiveis = v.disponiveis.split(",").map((x) => x.trim()).filter(Boolean);
    const pedida = v.ia && config.ias[v.ia]?.provider;
    if (pedida && e.cairam?.includes(pedida)) {
      e.cairam = e.cairam.filter((x) => x !== pedida);
      e.disponiveis = [...(e.disponiveis ?? []), pedida];
    }
    e.disponiveis = e.disponiveis?.filter((x) => !e.cairam?.includes(x));
    if (!e.disponiveis) throw new Error("Informe --disponiveis com os providerInstanceId que orchestrator_capabilities marca com canRunChildTask, separados por vírgula.");
    if (v.sem) {
      const provider = config.ias[v.sem]?.provider;
      if (!provider) throw new Error(`IA desconhecida: ${v.sem}.`);
      (e.cairam ??= []).push(provider);
      e.disponiveis = e.disponiveis.filter((x) => x !== provider);
      // A chamada que falhou não conta como trabalho feito.
      const ultima = (e.chamadas ?? []).findLastIndex((c) => c.ia === v.sem && c.papel === terceiro);
      if (ultima >= 0) {
        const [caiu] = e.chamadas!.splice(ultima, 1);
        // Quem caiu construindo pode ter deixado código pronto.
        if (caiu!.etapa === "construir") (e.construiram ??= []).push(caiu!.ia);
      }
      gravar(e); // Vale mesmo que não sobre ninguém para chamar.
    }
    const papel = terceiro ?? "";
    if (papel !== "refinar" && papel !== "pesquisar") exigirRefino(e);
    const planejou = coordenadora(e);
    const impedidas = papel === "revisar" ? construtoras(e) : papel === "construir" ? [...construtoras(e), ...(planejou ? [planejou] : [])] : planejou ? [planejou] : [];
    const pedir = (disponiveis: string[]) => escolher(config, {
      papel, risco: e.risco, ia: v.ia, modelo: v.modelo, esforco: v.esforco, impedidas, disponiveis,
      chamadas: (e.chamadas ?? []).filter((c) => c.papel === papel).map((c) => c.ia),
    });
    // Evita começar com uma IA que vai cair no meio. Se só restar ela, ou se ela foi pedida, vale assim mesmo.
    const todasAs = e.disponiveis, fora = v.ia ? [] : foraDoAr(lerVigia(PASTA), await limites(), agora).filter((x) => todasAs.includes(x));
    let escolha: ReturnType<typeof pedir>;
    try {
      escolha = pedir(todasAs.filter((x) => !fora.includes(x)));
      if (fora.length) console.log(`Fora desta chamada, por queda recente ou limite quase no fim: ${fora.join(", ")}`);
    } catch (erro) {
      if (!fora.length) throw erro;
      escolha = pedir(todasAs);
    }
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
    console.log(`Risco ${e.risco}: ${e.conferido!.motivo}`);
    if (antes && antes !== e.risco) console.log(`Subiu de ${antes}.${liberado(e) ? "" : " Mostre o objetivo ao usuário e espere o sim antes de continuar."}`);
    if (!liberado(e)) esperar(e, e.etapas.find((x) => x.nome === "planejar")!);
  } else if (qual === "escapou") {
    if (!v.texto) throw new Error("Informe --texto: o defeito que apareceu depois da entrega.");
    (e.escaparam ??= []).push(ocultar(v.texto));
  } else if (qual === "criterio") {
    const criterio = e.objetivo?.criterios[Number(terceiro) - 1];
    if (!criterio) throw new Error(`Critério ${terceiro ?? "(vazio)"} não existe.`);
    if (!v.prova) throw new Error("Informe --prova: o que mostra que o critério foi atingido.");
    Object.assign(criterio, { prova: ocultar(v.prova), commit: commitAtual(e) });
  } else if (qual === "etapa") {
    const nome = um(terceiro, ETAPAS, "Etapa");
    const estado = um(quarto, ESTADOS, "Estado");
    const etapa = e.etapas.find((x) => x.nome === nome)!;
    if (nome !== "planejar" && !liberado(e)) throw new Error("O usuário ainda não confirmou o objetivo. Mostre com `objetivo`, espere o sim e registre com `objetivo ID --confirmado`.");
    if (nome === "revisar" && estado === "feita" && e.risco && v.ia && construtoras(e).includes(v.ia)) throw new Error(`${v.ia} construiu, então a revisão precisa ser de outra IA.`);
    if (nome === "construir" && v.ia) (e.construiram ??= []).push(...(etapa.ia ? [etapa.ia] : []), v.ia);
    const ativa = estado === "andando" || estado === "aguardando";
    if (estado === "aguardando") esperar(e, etapa);
    Object.assign(etapa, { estado, ia: v.ia ?? etapa.ia, modelo: v.modelo ?? etapa.modelo, nota: v.nota ? ocultar(v.nota) : etapa.nota });
    etapa.inicio ??= agora;
    etapa.fim = ativa ? undefined : agora;
    if (nome === "revisar" && estado === "feita") {
      // Cada resposta vale por uma chamada. Com outra IA ainda lendo, a etapa não terminou.
      const abertas = (e.chamadas ?? []).filter((c) => c.papel === "revisar" && !c.respondida);
      if (!v.ia && new Set(abertas.map((c) => c.ia)).size > 1) throw new Error(`Mais de uma IA está revisando. Diga quem respondeu: --ia ${abertas.map((c) => c.ia).join(" ou --ia ")}.`);
      const respondeu = abertas.find((c) => !v.ia || c.ia === v.ia);
      if (respondeu) respondeu.respondida = true;
      const faltam = abertas.filter((c) => !c.respondida).map((c) => c.ia);
      if (faltam.length) {
        Object.assign(etapa, { estado: "andando", fim: undefined });
        console.log(`Falta a resposta de: ${faltam.join(", ")}. Não vai responder? Use \`chamar ${id} revisar --sem <ia>\`.`);
      }
    }
  } else if (qual === "rodar") {
    const comando = comandoDepois(argv, corte), soltar = v.pesado ? await pegarVez(comando) : undefined, comecou = Date.now();
    const r = spawnSync(comando, { shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    soltar?.();
    const saida = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
    process.stdout.write(saida);
    const teste = v["pega-bug"];
    // Aqui a falha é o resultado esperado, e o log da CI já é de uma execução que falhou.
    const pegou = teste !== undefined && saida.includes(teste) && (r.status !== 0 || /gh run view.*--log-failed/.test(comando));
    const codigo = teste === undefined ? r.status ?? 1 : pegou ? 0 : 1;
    if (teste !== undefined) console.log(pegou ? "\nProvado: o teste falha sem a mudança." : `\nNão provado: era para "${teste}" aparecer falhando.`);
    e = ler(id); // O comando pode ter demorado, e o registro pode ter mudado nesse tempo.
    e.provas.push({ comando: ocultar(comando), codigo, saida: ocultar(saida).slice(-4000), ms: Date.now() - comecou, quando: agora, pegaBug: teste, commit: commitAtual(e) });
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
  } else if (qual === "aceitar") {
    const pasta = e.conferido?.pasta;
    if (!pasta || !existsSync(pasta)) throw new Error("Sem a pasta da mudança não dá para conferir o que vai entrar.");
    const repo = repositorio(pasta);
    const limite = () => limiteDeAceite(lerPerfil(PASTA, pasta), repo);
    if (!repo || !limite()) throw new Error("Este projeto não tem aceite automático: o merge espera o ok do usuário.");
    const ramo = git(pasta, "branch", "--show-current");
    if (!ramo) throw new Error("A pasta da mudança não está em uma branch.");
    const pr = lerPr(gh(["pr", "list", "--repo", `github.com/${repo}`, "--head", ramo, "--state", "open", "--json", Object.keys(CAMPOS_DO_PR).join(",")]), commitAtual(e));
    // Mede contra a base que está no GitHub agora. A cópia local pode estar velha e esconder arquivos.
    const base = git(pasta, "fetch", "--quiet", "origin", `refs/heads/${pr.baseRefName}`) === undefined ? undefined : git(pasta, "rev-parse", "FETCH_HEAD");
    if (!base) throw new Error(`Não consegui baixar ${pr.baseRefName} para medir a mudança.`);
    const { risco, motivo } = medida(pasta, base, pr.headRefOid);
    const verdes = workflowsVerdes(JSON.parse(gh(["api", "--hostname", "github.com", `repos/${repo}/actions/runs?head_sha=${pr.headRefOid}&per_page=100`])));
    e = ler(id); // O registro e a permissão podem ter mudado durante as consultas.
    subir(e, risco, motivo);
    gravar(e);
    const motivos = [...impedimentos(e, limite(), commitAtual(e), pr), ...(verdes ? [] : ["algum workflow não está verde neste commit"])];
    if (motivos.length) throw new Error(`Não aceitei o PR: ${motivos.join("; ")}.`);
    // A API só faz o merge imediato. `gh pr merge` poderia deixá-lo agendado e entrar depois, sem conferência.
    const merge = JSON.parse(gh(["api", "--hostname", "github.com", "--method", "PUT", `repos/${repo}/pulls/${pr.number}/merge`, "-f", "merge_method=squash", "-f", `sha=${pr.headRefOid}`, "-f", `commit_title=${pr.title} (#${pr.number})`]));
    if (merge.merged !== true) throw new Error("O GitHub não confirmou o merge. Veja o PR antes de dizer que foi aceito.");
    e = ler(id);
    e.aceito = { pr: pr.number, commit: String(merge.sha), quando: agora };
    e.etapas.find((x) => x.nome === "entregar")!.nota = `PR #${pr.number} aceito pela fábrica`;
    console.log(`PR #${pr.number} aceito. Commit na ${pr.baseRefName}: ${merge.sha}. Se ele publica, confira agora se a versão nova está no ar.`);
  } else {
    const estado = um(terceiro, ["pronta", "parada"], "Resultado");
    for (const nome of ["sem-teste", "sem-releitura", "ci-cobre"] as const) {
      if (v[nome]?.trim() === "") throw new Error(`--${nome} precisa de um motivo.`);
    }
    if (v["sem-teste"]) e.semTeste = ocultar(v["sem-teste"]);
    // Valem só para esta tentativa: um commit novo pede motivo novo.
    e.semReleitura = v["sem-releitura"] && ocultar(v["sem-releitura"]);
    e.ciCobre = v["ci-cobre"] && ocultar(v["ci-cobre"]);
    // Mede de novo: as correções da revisão podem ter mudado o tamanho ou o lugar da mudança.
    if (estado === "pronta" && e.conferido && existsSync(e.conferido.pasta)) conferir(e, e.conferido.pasta, e.conferido.base);
    if (estado === "pronta" && e.ciCobre) exigirCiVerde(e);
    const falta = estado === "pronta" ? pendencias(e) : [];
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
    if (estado === "pronta") Object.assign(entregar, { estado: "feita", inicio: entregar.inicio ?? agora, fim: agora });
    for (const x of e.etapas) if (x.estado === "andando" || x.estado === "aguardando") Object.assign(x, { estado: "parada", fim: agora });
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
