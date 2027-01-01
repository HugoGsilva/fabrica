import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const ETAPAS = ["planejar", "construir", "verificar", "revisar", "entregar"];
const ESTADOS = ["andando", "aguardando", "feita", "falhou", "pulada"];
const PORTA = Number(process.env["FABRICA_PORTA"] ?? 4870);
const PASTA = process.env["FABRICA_PASTA"] ?? join(homedir(), ".fabrica");
const OCIOSO_MS = 30 * 60_000;
/** Repositório que recebe os atritos. Com FABRICA_REPO vazio, eles ficam só nesta máquina. */
const REPOSITORIO = process.env["FABRICA_REPO"] ?? "HugoGsilva/fabrica";

type Etapa = { nome: string; estado: string; ia?: string; modelo?: string; nota?: string; inicio?: number; fim?: number };
type Prova = { comando: string; codigo: number; saida: string; ms: number; quando: number };
type Achado = { id: number; tipo: string; texto: string; local?: string; estado: string };
type Objetivo = { texto: string; criterios: { texto: string; prova?: string }[]; confirmado: boolean; contestado?: string };
type Atrito = { chave: string; texto: string; sugestao?: string; enviado?: boolean };
export type Execucao = {
  id: string; titulo: string; projeto: string; inicio: number; fim?: number;
  estado: string; nota?: string; etapas: Etapa[]; provas: Prova[]; achados: Achado[]; atritos?: Atrito[];
  objetivo?: Objetivo;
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
function gravar(e: Execucao): void {
  mkdirSync(PASTA, { recursive: true });
  const temporario = `${arquivo(e.id)}.tmp`;
  writeFileSync(temporario, JSON.stringify(e));
  renameSync(temporario, arquivo(e.id));
}

/** Esconde os formatos mais comuns de credencial. Não substitui o cuidado de não imprimi-las. */
export function ocultar(texto: string): string {
  return texto
    .replace(/\b(sk-|ghp_|gho_|ghs_|github_pat_|xox[abp]-|AKIA|AIza)[\w-]{8,}/g, "$1***")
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

function gh(args: string[], entrada?: string): string {
  const r = spawnSync("gh", args, { encoding: "utf8", input: entrada, windowsHide: true });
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

/** Motivos que impedem encerrar como pronta. */
export function pendencias(e: Execucao): string[] {
  const falta: string[] = [];
  const abertos = e.achados.filter((a) => a.tipo === "bloqueante" && a.estado === "aberto").length;
  if (abertos) falta.push(`${abertos} bloqueante(s) em aberto`);
  if (e.objetivo && !e.objetivo.confirmado) falta.push("objetivo sem o sim do usuário");
  e.objetivo?.criterios.forEach((c, i) => { if (!c.prova) falta.push(`critério ${i + 1} sem prova: ${c.texto}`); });
  const ultimas = new Map(e.provas.map((p) => [p.comando, p.codigo]));
  if (!ultimas.size) falta.push("nenhuma prova registrada");
  for (const [comando, codigo] of ultimas) if (codigo !== 0) falta.push(`prova falhando: ${comando}`);
  for (const etapa of e.etapas.filter((x) => x.nome !== "entregar")) {
    if (etapa.estado !== "feita" && etapa.estado !== "pulada") falta.push(`etapa pendente: ${etapa.nome}`);
  }
  return falta;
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
        const lista = readdirSync(PASTA).filter((f) => f.endsWith(".json")).map((f) => ler(basename(f, ".json")))
          .sort((a, b) => b.inicio - a.inicio).slice(0, 20).map(({ id, titulo, estado }) => ({ id, titulo, estado }));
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
      objetivo: { texto: "", criterios: [], confirmado: false },
    };
    gravar(e);
    console.log(`ID: ${e.id}`);
    console.log((await garantirServidor()) ? `Painel: http://127.0.0.1:${PORTA}/#${e.id}` : `Painel fora do ar (porta ${PORTA}). O registro continua funcionando.`);
    return;
  }

  const acoes = ["objetivo", "criterio", "etapa", "rodar", "achado", "atrito", "feedback", "encerrar"] as const;
  const qual = um(acao, acoes, "Comando");
  let e = ler(id);
  if (qual === "objetivo") {
    const planejar = e.etapas.find((x) => x.nome === "planejar")!;
    if (v.confirmado) {
      if (!e.objetivo?.texto) throw new Error("Registre o objetivo antes de confirmar.");
      e.objetivo.confirmado = true;
      Object.assign(planejar, { estado: "feita", inicio: planejar.inicio ?? agora, fim: agora });
    } else {
      if (!v.texto || !v.criterio?.length) throw new Error("Informe --texto e pelo menos um --criterio.");
      e.objetivo = { texto: ocultar(v.texto), criterios: v.criterio.map((c) => ({ texto: ocultar(c) })), confirmado: false, contestado: v.contestado && ocultar(v.contestado) };
      Object.assign(planejar, { estado: "aguardando", inicio: planejar.inicio ?? agora, fim: undefined });
    }
  } else if (qual === "criterio") {
    const criterio = e.objetivo?.criterios[Number(terceiro) - 1];
    if (!criterio) throw new Error(`Critério ${terceiro ?? "(vazio)"} não existe.`);
    if (!v.prova) throw new Error("Informe --prova: o que mostra que o critério foi atingido.");
    criterio.prova = ocultar(v.prova);
  } else if (qual === "etapa") {
    const nome = um(terceiro, ETAPAS, "Etapa");
    const estado = um(quarto, ESTADOS, "Estado");
    const etapa = e.etapas.find((x) => x.nome === nome)!;
    if (nome !== "planejar" && e.objetivo && !e.objetivo.confirmado) throw new Error("O usuário ainda não confirmou o objetivo. Mostre com `objetivo`, espere o sim e registre com `objetivo ID --confirmado`.");
    const ativa = estado === "andando" || estado === "aguardando";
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
    const codigo = r.status ?? 1;
    e = ler(id); // O comando pode ter demorado, e o registro pode ter mudado nesse tempo.
    e.provas.push({ comando: ocultar(comando), codigo, saida: ocultar(saida).slice(-4000), ms: Date.now() - agora, quando: agora });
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
    const falta = estado === "pronta" ? pendencias(e) : [];
    if (!e.atritos?.length && !v["sem-atrito"]) falta.push("registre os atritos desta execução ou use --sem-atrito");
    if (falta.length) throw new Error(`Não dá para encerrar: ${falta.join("; ")}.`);
    Object.assign(e, { estado, fim: agora, nota: v.nota ? ocultar(v.nota) : undefined });
    const entregar = e.etapas.find((x) => x.nome === "entregar")!;
    if (estado === "pronta") Object.assign(entregar, { estado: "feita", inicio: entregar.inicio ?? agora, fim: agora });
    for (const x of e.etapas) if (x.estado === "andando" || x.estado === "aguardando") Object.assign(x, { estado: "falhou", fim: agora });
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
