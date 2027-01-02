import { exec, execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { citar } from "./texto.ts";

/** O que o T3 sabe de uma conversa. */
export type Conversa = {
  status: string; provider: string; link?: string; erro?: string;
  /** Perguntas abertas na tela do T3, esperando o usuário. */
  pendentes: number;
  /** O T3 vigia um PR dela e a acorda quando a CI termina. */
  esperaCi: boolean;
  arquivada: boolean;
  mexeu: number;
};
export type Limite = { sobra: number; volta?: number };

const instalado = join(homedir(), ".t3", "bin", process.platform === "win32" ? "t3.cmd" : "t3");

/**
 * Chama o `t3` desta máquina. Sem ele, ou com erro, devolve undefined: a fábrica funciona sem essa ajuda.
 * Texto livre vai sempre por `entrada`, porque no Windows os argumentos passam pelo shell.
 */
function t3(args: string[], entrada = ""): Promise<any> {
  const simulado = process.env["FABRICA_T3"]; // Nos testes é um script. Vazio desliga.
  if (simulado === "") return Promise.resolve(undefined);
  const programa = process.env["T3CODE_CLI_PATH"] ?? (existsSync(instalado) ? instalado : "t3");
  const opcoes = { encoding: "utf8", timeout: 20_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 } as const;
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

export async function conversa(id: string): Promise<Conversa | undefined> {
  const r = await t3(["thread", "show", id, "--messages", "1", "--json"]);
  const t = r?.thread;
  if (typeof t?.status !== "string") return undefined;
  return {
    status: t.status, provider: t.providerInstanceId, link: t.link ?? undefined,
    erro: typeof r.error === "string" ? r.error : r.error?.message,
    pendentes: t.pendingRequestCount ?? 0,
    esperaCi: lista(t.pullRequests).some((p: any) => p.watching && p.state === "open"),
    arquivada: Boolean(t.archived || t.settled),
    mexeu: Date.parse(t.updatedAt) || 0,
  };
}

/** Manda um texto para a conversa. Com `para`, troca antes a IA que a conduz. */
export async function enviar(id: string, texto: string, para?: { provider: string; modelo: string; opcoes: Record<string, string> }): Promise<boolean> {
  if (para) {
    const opcoes = Object.entries(para.opcoes).flatMap(([nome, valor]) => ["--option", `${nome}=${valor}`]);
    if (!await t3(["thread", "configure", id, "--provider", para.provider, "--model", para.modelo, ...opcoes, "--json"])) return false;
  }
  return await t3(["thread", "send", id, "-", "--json"], texto) !== undefined;
}
