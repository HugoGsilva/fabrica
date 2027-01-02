import { exec, execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { citar } from "./texto.ts";

export type Pr = { numero: number; repo: string; url: string; estado: string };
/** O que o T3 sabe de uma conversa. */
export type Conversa = {
  status: string; provider: string; link?: string; erro?: string;
  /** Perguntas abertas na tela do T3, esperando o usuário. */
  pendentes: number;
  /** O T3 vigia um PR dela e a acorda quando a CI termina. */
  esperaCi: boolean;
  /** Encerrou o turno e não tem nenhuma IA trabalhando para ela: só volta quando a CI terminar. Só `conversas` sabe. */
  soEsperaCi: boolean;
  arquivada: boolean;
  mexeu: number;
  prs: Pr[];
};
export type Limite = { sobra: number; volta?: number };
export type Quem = { provider: string; modelo: string; opcoes: Record<string, string> };
type Nome = { id: string; titulo: string };

const instalado = join(homedir(), ".t3", "bin", process.platform === "win32" ? "t3.cmd" : "t3");

/**
 * Chama o `t3` desta máquina. Sem ele, ou com erro, devolve undefined: a fábrica funciona sem essa ajuda.
 * Texto livre vai sempre por `entrada`, porque no Windows os argumentos passam pelo shell.
 */
function t3(args: string[], entrada = "", timeout = 20_000): Promise<any> {
  const simulado = process.env["FABRICA_T3"]; // Nos testes é um script. Vazio desliga.
  if (simulado === "") return Promise.resolve(undefined);
  const programa = process.env["T3CODE_CLI_PATH"] ?? (existsSync(instalado) ? instalado : "t3");
  const opcoes = { encoding: "utf8", timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 } as const;
  return new Promise<any>((pronto) => {
    const terminar = (erro: Error | null, saida: string) => {
      try {
        pronto(erro ? undefined : JSON.parse(saida));
      } catch {
        pronto(undefined);
      }
    };
    const filho = simulado ? execFile(process.execPath, [simulado, ...args], opcoes, terminar)
      : process.platform === "win32" ? exec(`"${programa}" ${args.map(citar).join(" ")}`, opcoes, terminar)
      : execFile(programa, args, opcoes, terminar);
    filho.stdin?.on("error", () => {}); // O comando pode terminar sem ler a entrada.
    filho.stdin?.end(entrada);
  }).catch(() => undefined);
}
/** O T3 muda de versão sozinho: um campo em outro formato não pode derrubar quem consulta. */
const lista = (valor: unknown): any[] => (Array.isArray(valor) ? valor.filter((x) => x && typeof x === "object") : []);

/** Quanto resta do limite de cada assinatura, pelo provedor. Conta a janela mais apertada. */
export async function limites(): Promise<Record<string, Limite>> {
  const achados: Record<string, Limite> = {};
  for (const conta of lista((await t3(["usage", "limits"]))?.accounts)) {
    // Há janelas que valem para um modelo só. Elas não dizem se a IA inteira parou.
    const janelas = lista(conta.limits?.windows).filter((j: any) => Number.isFinite(j.remainingPercent) && !/fable|opus|sonnet|haiku/i.test(j.label ?? ""));
    const apertada = janelas.toSorted((a: any, b: any) => a.remainingPercent - b.remainingPercent)[0];
    // Com duas contas da mesma IA, vale a que tem mais.
    if (apertada && apertada.remainingPercent >= (achados[conta.driver]?.sobra ?? 0)) {
      achados[conta.driver] = { sobra: apertada.remainingPercent, volta: Date.parse(apertada.resetsAt) || undefined };
    }
  }
  return achados;
}

function lerConversa(t: any, erro?: any): Conversa | undefined {
  if (typeof t?.status !== "string") return undefined;
  const prs = lista(t.pullRequests), pendentes = lista(t.pendingBackgroundTasks);
  return {
    status: t.status, provider: t.providerInstanceId, link: /^https:/.test(t.link) ? t.link : undefined,
    erro: typeof erro === "string" ? erro : erro?.message,
    // `show` conta as perguntas abertas, e `list` só diz se há alguma.
    pendentes: t.pendingRequestCount ?? Number(t.waitingForInput === true),
    esperaCi: prs.some((p) => p.watching && p.state === "open"),
    soEsperaCi: t.status === "waiting" && pendentes.length > 0 && pendentes.every((p) => String(p.taskId).startsWith("pull-request-watch:")),
    arquivada: Boolean(t.archived || t.settled),
    mexeu: Date.parse(t.updatedAt) || 0,
    prs: prs.filter((p) => /^https:/.test(p.url)).map((p) => ({ numero: p.number, repo: String(p.repository).toLowerCase(), url: p.url, estado: p.state })),
  };
}

export async function conversa(id: string): Promise<Conversa | undefined> {
  const r = await t3(["thread", "show", id, "--messages", "1", "--json"]);
  return lerConversa(r?.thread, r?.error);
}

/** As conversas do projeto que contém a pasta, em uma consulta só. Não traz o texto do erro. */
export async function conversas(pasta: string): Promise<Record<string, Conversa>> {
  return Object.fromEntries(lista(await t3(["thread", "list", "--json", "--project", pasta])).flatMap((t) => {
    const c = lerConversa(t);
    return c ? [[t.threadId, c]] : [];
  }));
}

const comQuem = ({ provider, modelo, opcoes }: Quem) => ["--provider", provider, "--model", modelo, ...Object.entries(opcoes).flatMap(([nome, valor]) => ["--option", `${nome}=${valor}`])];

/** O título vai como argumento, e no Windows alguns sinais mudariam o comando. O id da tarefa separa as que têm o mesmo título. */
const tituloDaConversa = (titulo: string, tarefa: string) => `Fábrica: ${titulo.replace(/[^\p{L}\p{N}.,:()/-]+/gu, " ").trim().slice(0, 80).trim()} (${tarefa})`;

/** Abre uma conversa em uma worktree nova, criada a partir de `base`, e devolve o id dela. */
export async function abrir(pasta: string, tarefa: Nome, texto: string, quem: Quem, base: string): Promise<string | undefined> {
  const r = await t3(["thread", "start", pasta, "-", "--title", tituloDaConversa(tarefa.titulo, tarefa.id), ...comQuem(quem), "--worktree", base, "--json"], texto, 120_000);
  return typeof r?.threadId === "string" ? r.threadId : undefined;
}

/** O id da conversa que `abrir` já criou para a tarefa. Nulo se não há nenhuma em uso, e undefined se o T3 não respondeu. */
export async function procurar(pasta: string, tarefa: Nome): Promise<string | null | undefined> {
  const r = await t3(["thread", "list", "--json", "--project", pasta]);
  // A que falhou, foi cancelada ou foi guardada pelo usuário não anda mais.
  return r && (lista(r).find((t) => t.title === tituloDaConversa(tarefa.titulo, tarefa.id) && !t.settled && !["failed", "cancelled"].includes(t.status))?.threadId ?? null);
}

/** Manda um texto para a conversa. Com `para`, troca antes a IA que a conduz. */
export async function enviar(id: string, texto: string, para?: Quem): Promise<boolean> {
  if (para && !await t3(["thread", "configure", id, ...comQuem(para), "--json"])) return false;
  return await t3(["thread", "send", id, "-", "--json"], texto) !== undefined;
}
